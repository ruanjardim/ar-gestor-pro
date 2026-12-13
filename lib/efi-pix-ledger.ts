import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb, withClientBillingLock, type Database } from '@/db';
import {
  efiPixCharges as charges, efiPixPayments as payments, financeAccounts, financeEntryDetails, financialTransactions,
  subscriptionEvents, whatsappCollectionMessages,
} from '@/db/schema';
import { writeAudit } from '@/lib/auth';
import { isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { EfiPixError } from '@/lib/efi-pix-bank';
import { financeSources, ledgerCents } from '@/lib/enterprise-finance';
import { lockFinanceOrganization } from '@/lib/finance-actions';
import type { FinanceTx } from '@/lib/finance-ledger';
import type { VerifiedEfiPayment } from '@/lib/efi-pix-rules';
import { recordVerifiedEfiRenewal, selectClient } from '@/lib/subscription-service';
import { reminderOffsets } from '@/lib/whatsapp-collection-rules';

export type EfiCharge = typeof charges.$inferSelect;
type EfiPayment = typeof payments.$inferSelect;
type Reconcile = { actorId: number; receiptId: number } | { actorId: number; bookWithoutRenewal: true };
const reminderKinds = Object.keys(reminderOffsets);

export async function getPixAccount(db: Pick<Database, 'select'>, organizationId: number, accountId: number) {
  const [account] = await db.select({ id: financeAccounts.id, name: financeAccounts.name }).from(financeAccounts)
    .where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.organizationId, organizationId), eq(financeAccounts.kind, 'bank'))).limit(1);
  return account ?? null;
}

async function recordFee(tx: FinanceTx, charge: EfiCharge, row: EfiPayment, cents: number, feeSource: 'bank' | 'statement',
  feeDate: string, actorId: number | null, reference: string) {
  const now = new Date().toISOString();
  let feeId: number | null = null;
  if (cents) {
    const [entry] = await tx.insert(financialTransactions).values({
      organizationId: charge.organizationId, createdBy: actorId, type: 'expense', category: 'Tarifas bancárias',
      description: 'Tarifa de recebimento Pix Efí', amount: cents / 100, transactionDate: feeDate,
      settledDate: feeDate, status: 'realized', source: financeSources.efiPixFee, createdAt: now,
    }).$returningId();
    feeId = entry.id;
    await tx.insert(financeEntryDetails).values({
      transactionId: entry.id, organizationId: charge.organizationId, accountId: charge.accountId,
      reconciledOn: saoPauloDateKey(), reconciliationReference: reference || row.e2eId,
    });
  }
  await tx.update(payments).set({ feeCents: cents, feeSource, feeId, updatedAt: now })
    .where(and(eq(payments.organizationId, charge.organizationId), eq(payments.id, row.id)));
  if (feeSource === 'statement') {
    await writeAudit({ organizationId: charge.organizationId, id: actorId }, 'efi_pix_fee', 'financial_transaction',
      feeId ?? row.receiptId, 'Tarifa confirmada no extrato Efí.', tx);
  }
}

async function matchingReceipt(tx: FinanceTx, charge: EfiCharge, payment: VerifiedEfiPayment, receiptId: number) {
  const [row] = await tx.select({ entry: financialTransactions, details: financeEntryDetails })
    .from(financialTransactions).leftJoin(financeEntryDetails, and(eq(financeEntryDetails.transactionId, financialTransactions.id),
      eq(financeEntryDetails.organizationId, charge.organizationId)))
    .where(and(eq(financialTransactions.id, receiptId), eq(financialTransactions.organizationId, charge.organizationId),
      eq(financialTransactions.clientId, charge.clientId))).limit(1).for('update');
  const paidOn = saoPauloDateKey(new Date(payment.paidAt));
  if (!row || row.entry.type !== 'income' || row.entry.status !== 'realized' || row.details?.accountId !== charge.accountId
    || ledgerCents(row.entry.amount) !== payment.grossCents || (row.entry.settledDate || row.entry.transactionDate) !== paidOn
    || [financeSources.reversal, financeSources.efiPix, financeSources.efiPixUnallocated].some(source => source === row.entry.source)) {
    throw new EfiPixError('Selecione um recebimento do mesmo cliente, conta, valor e data do Pix.', 409);
  }
  const [reversed] = await tx.select({ id: financeEntryDetails.transactionId }).from(financeEntryDetails)
    .where(and(eq(financeEntryDetails.organizationId, charge.organizationId), eq(financeEntryDetails.reversesId, receiptId))).limit(1);
  const [used] = await tx.select({ id: payments.id }).from(payments).where(eq(payments.receiptId, receiptId)).limit(1);
  if (reversed || used) throw new EfiPixError('O recebimento indicado já foi estornado ou conciliado com um Pix.', 409);
  const [event] = await tx.select({ startsOn: subscriptionEvents.startsOn }).from(subscriptionEvents)
    .where(and(eq(subscriptionEvents.organizationId, charge.organizationId), eq(subscriptionEvents.clientId, charge.clientId),
      eq(subscriptionEvents.financialTransactionId, receiptId))).limit(1);
  if (event && event.startsOn !== charge.dueDate) throw new EfiPixError('O recebimento já foi aplicado a outro ciclo da assinatura.', 409);
  return Boolean(event);
}

async function bookUnallocated(tx: FinanceTx, charge: EfiCharge, payment: VerifiedEfiPayment, actorId: number, clientExists: boolean) {
  const date = saoPauloDateKey(new Date(payment.paidAt));
  const [entry] = await tx.insert(financialTransactions).values({
    organizationId: charge.organizationId, clientId: clientExists ? charge.clientId : null, createdBy: actorId, type: 'income',
    category: 'Recebimentos Pix a conciliar', description: 'Recebimento Pix Efí em conciliação', amount: payment.grossCents / 100,
    transactionDate: date, settledDate: date, status: 'realized', source: financeSources.efiPixUnallocated, createdAt: new Date().toISOString(),
  }).$returningId();
  return entry.id;
}

async function cancelCycleReminders(tx: FinanceTx, charge: EfiCharge, now: string) {
  await tx.update(whatsappCollectionMessages).set({
    state: 'canceled', reason: 'Pagamento Pix confirmado para este ciclo.', updatedAt: now,
  }).where(and(eq(whatsappCollectionMessages.organizationId, charge.organizationId),
    eq(whatsappCollectionMessages.clientId, charge.clientId), eq(whatsappCollectionMessages.dueDate, charge.dueDate),
    inArray(whatsappCollectionMessages.kind, reminderKinds), eq(whatsappCollectionMessages.state, 'scheduled')));
}

export function recordEfiPayment(charge: EfiCharge, bank: VerifiedEfiPayment, reconciliation?: Reconcile) {
  const { organizationId, clientId } = charge;
  if (bank.txid !== charge.txid || bank.paidAt < new Date(Date.parse(charge.createdAt) - 120_000).toISOString()
    || bank.paidAt > new Date(Date.now() + 300_000).toISOString()) {
    throw new EfiPixError('O comprovante bancário não pertence a esta cobrança.', 409);
  }
  return withClientBillingLock(organizationId, clientId, db => db.transaction(async tx => {
    await lockFinanceOrganization(tx, organizationId);
    const user = { organizationId, id: reconciliation?.actorId ?? null };
    const now = new Date().toISOString();
    const scope = and(eq(payments.organizationId, organizationId), eq(payments.environment, charge.environment), eq(payments.e2eId, bank.e2eId));
    const [previous] = await tx.select().from(payments).where(scope).limit(1).for('update');
    if (previous && (previous.chargeId !== charge.id || previous.grossCents !== bank.grossCents || previous.paidAt !== bank.paidAt)) {
      throw new EfiPixError('Os dados bancários divergem do recebido anteriormente. Confira o extrato da Efí.', 409);
    }
    if (!previous) {
      await tx.insert(payments).values({
        organizationId, environment: charge.environment, chargeId: charge.id, e2eId: bank.e2eId, grossCents: bank.grossCents,
        paidAt: bank.paidAt, state: 'review', recordedAt: now, updatedAt: now,
      });
    }
    const [payment] = previous ? [previous] : await tx.select().from(payments).where(scope).limit(1);
    const account = await getPixAccount(tx, organizationId, charge.accountId);
    const client = await selectClient(tx, organizationId, clientId, true);
    let receiptId = payment.receiptId;
    let state = payment.state;
    let reason = '';
    if (bank.hasRefund) reason = 'A Efí informa uma devolução. Confira o extrato antes de ajustar o Financeiro.';
    else if (!account) reason = 'A conta bancária vinculada à cobrança está indisponível.';
    else if (!receiptId && reconciliation && 'bookWithoutRenewal' in reconciliation) {
      const date = saoPauloDateKey(new Date(bank.paidAt));
      const [nearby] = await tx.select({ id: financialTransactions.id }).from(financialTransactions)
        .where(and(eq(financialTransactions.organizationId, organizationId), eq(financialTransactions.clientId, clientId),
          eq(financialTransactions.status, 'realized'), eq(financialTransactions.type, 'income'),
          eq(financialTransactions.amount, bank.grossCents / 100),
          sql`COALESCE(${financialTransactions.settledDate}, ${financialTransactions.transactionDate}) = ${date}`)).limit(1);
      if (nearby) throw new EfiPixError('Já existe um recebimento do mesmo cliente, valor e data. Use o vínculo ao lançamento existente.', 409);
      receiptId = await bookUnallocated(tx, charge, bank, reconciliation.actorId, Boolean(client));
      state = 'unallocated';
      await writeAudit(user, 'efi_pix_unallocated', 'financial_transaction', receiptId, 'Recebimento conferido na Efí, sem renovar a assinatura.', tx);
    } else if (!receiptId) {
      const [other] = await tx.select({ id: payments.id }).from(payments)
        .where(and(eq(payments.organizationId, organizationId), eq(payments.chargeId, charge.id),
          inArray(payments.state, ['applied', 'linked', 'unallocated']))).limit(1);
      const existing = reconciliation && 'receiptId' in reconciliation ? reconciliation.receiptId : undefined;
      const alreadyRenewed = existing ? await matchingReceipt(tx, charge, bank, existing) : false;
      if (existing && (alreadyRenewed || !client || client.dueDate !== charge.dueDate || bank.grossCents !== charge.expectedCents || other)) {
        receiptId = existing;
        state = 'linked';
      } else if (other) reason = 'Já existe outro Pix registrado para esta cobrança.';
      else if (bank.grossCents !== charge.expectedCents) reason = 'O valor recebido difere do valor emitido.';
      else if (!client) reason = 'O cadastro vinculado à cobrança está indisponível.';
      else {
        const result = await recordVerifiedEfiRenewal(tx, user, client, {
          ...bank, dueDate: charge.dueDate, revision: charge.billingRevision, receiptId: existing,
        });
        receiptId = result.receiptId ?? null;
        state = receiptId ? existing ? 'linked' : 'applied' : 'review';
        reason = result.reason ?? '';
      }
      if (receiptId && state === 'linked') {
        await writeAudit(user, 'efi_pix_link', 'financial_transaction', receiptId, 'Recebimento vinculado ao Pix confirmado na Efí.', tx);
      }
    }
    if (receiptId && !previous?.receiptId) {
      const financialDetails = { accountId: charge.accountId, reconciledOn: saoPauloDateKey(), reconciliationReference: 'Efí Pix ' + bank.e2eId };
      await tx.insert(financeEntryDetails).values({ ...financialDetails, organizationId, transactionId: receiptId })
        .onDuplicateKeyUpdate({ set: financialDetails });
      if (state === 'applied' || state === 'linked' && client?.dueDate !== charge.dueDate) await cancelCycleReminders(tx, charge, now);
    }
    if (bank.hasRefund) state = 'review';
    if (reason && (previous?.reason !== reason || previous.state !== state)) {
      await writeAudit(user, 'efi_pix_review', 'client', clientId, reason, tx);
    }
    const feeCents = bank.feeCents ?? payment.feeCents;
    if (account && receiptId && !bank.hasRefund && payment.feeSource === null && feeCents !== null) {
      await recordFee(tx, charge, payment, feeCents, 'bank', saoPauloDateKey(new Date(bank.paidAt)), user.id, '');
    }
    await tx.update(payments).set({ receiptId, state, reason, updatedAt: now,
      ...(payment.feeSource === null && !receiptId && feeCents !== null ? { feeCents } : {}),
    }).where(scope);
    await tx.update(charges).set({ state: state === 'review' || state === 'unallocated' ? 'review' : 'completed', result: reason,
      updatedAt: now }).where(and(eq(charges.id, charge.id), eq(charges.organizationId, organizationId)));
    return { state, receiptId, paymentId: payment.id };
  }));
}

export async function reconcileStatementFee(organizationId: number, environment: string, actorId: number, id: number,
  feeCents: number, feeDate: string, reference: string) {
  if (!Number.isSafeInteger(feeCents) || feeCents < 0 || !isDateKey(feeDate) || feeDate > saoPauloDateKey() || !reference.trim() || reference.length > 160) {
    throw new EfiPixError('Informe a tarifa, a data efetiva e a referência do extrato Efí.');
  }
  return getDb().transaction(async tx => {
    await lockFinanceOrganization(tx, organizationId);
    const [row] = await tx.select({ payment: payments, charge: charges }).from(payments).innerJoin(charges, and(
      eq(charges.id, payments.chargeId), eq(charges.organizationId, organizationId), eq(charges.environment, environment),
    )).where(and(eq(payments.id, id), eq(payments.organizationId, organizationId), eq(payments.environment, environment))).limit(1).for('update');
    if (!row?.payment.receiptId) throw new EfiPixError('Registre ou vincule o recebimento antes de conciliar a tarifa.', 409);
    const { payment, charge } = row;
    if (payment.feeSource) {
      if (payment.feeCents === feeCents) return;
      throw new EfiPixError('A tarifa já foi conciliada com outro valor. Confira o histórico.', 409);
    }
    if (feeCents > payment.grossCents || feeDate < saoPauloDateKey(new Date(payment.paidAt))) {
      throw new EfiPixError('A tarifa não pode superar o recebido nem ter data anterior ao Pix.');
    }
    if (!await getPixAccount(tx, organizationId, charge.accountId)) throw new EfiPixError('A conta bancária vinculada não está disponível.', 409);
    await recordFee(tx, charge, payment, feeCents, 'statement', feeDate, actorId, reference.trim());
  });
}
