import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/db';
import {
  clients, deviceAppLicenses, financeAccounts, financeClassifications, financeEntryDetails, financeOperations, financeReceipts,
  financialTransactions, operationalPaymentOutbox, organizations,
} from '@/db/schema';
import { writeAudit, type SessionUser } from '@/lib/auth';
import { isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { isSubscriptionCharge, paymentMethods } from '@/lib/subscription-billing';
import { appCostCategory, appInvestmentCategory, appRevenueCategory, licensePaymentMethod } from '@/lib/app-license';
import {
  allocationSign, buildSchedule, cashLines, financeSources, generalAccount, isFinancialType, ledgerCents, maxFinanceCents,
  maxReceiptBytes, readCents, type FinanceDetail,
} from '@/lib/enterprise-finance';
import { loadFinanceLedger, type FinanceTx } from '@/lib/finance-ledger';
import { isOperationalPayment, queueOperationalPayment } from '@/lib/operational-payment-outbox';
import { subscriptionEntryLink } from '@/lib/subscription-events';

type Form = Record<string, unknown>;
type LedgerInput = Omit<typeof financialTransactions.$inferInsert, 'organizationId' | 'createdBy' | 'createdAt'>;
type Context = { tx: FinanceTx; user: SessionUser; operationId: number; today: string; at: string };

export class FinanceError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

function validId(value: unknown, optional = false) {
  if (optional && (value === '' || value === null || value === undefined || value === 0 || value === '0')) return null;
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 2_147_483_647) throw new FinanceError('Identificador inválido.');
  return id;
}

const str = (value: unknown) => typeof value === 'string' ? value.trim() : '';
function field(value: unknown, max: number, label: string, optional = false) {
  const content = str(value);
  if ((!content && !optional) || content.length > max) throw new FinanceError('Confira o campo ' + label + '.');
  return content;
}

function dateField(value: unknown, label: string, latest?: string) {
  const date = str(value);
  if (!isDateKey(date) || date < '1900-01-01' || date > '2199-12-31' || (latest && date > latest)) {
    throw new FinanceError(label + (latest ? ' deve ser uma data válida até ' + latest.split('-').reverse().join('/') + '.' : ' inválida.'));
  }
  return date;
}

function centsField(value: unknown, label: string, zero = false, signed = false) {
  const cents = readCents(value, signed);
  if (cents === null || (!zero && cents === 0)) throw new FinanceError(label + ' deve ser um valor válido com até duas casas decimais.');
  return cents;
}

const transactionScope = (organizationId: number, id: number) =>
  and(eq(financialTransactions.id, id), eq(financialTransactions.organizationId, organizationId));
const detailScope = (organizationId: number, id: number) =>
  and(eq(financeEntryDetails.transactionId, id), eq(financeEntryDetails.organizationId, organizationId));
const accountScope = (organizationId: number, id: number) =>
  and(eq(financeAccounts.id, id), eq(financeAccounts.organizationId, organizationId));

async function storedAccount(ctx: Context, id: number) {
  const [row] = await ctx.tx.select({ archivedAt: financeAccounts.archivedAt }).from(financeAccounts)
    .where(accountScope(ctx.user.organizationId, id)).limit(1);
  if (!row) throw new FinanceError('Conta bancária ou caixa inválido para esta empresa.');
  return row;
}

async function account(ctx: Context, value: unknown) {
  const id = validId(value, true);
  if (id === null) return null;
  const row = await storedAccount(ctx, id);
  if (row.archivedAt) throw new FinanceError('Esta conta está arquivada. Selecione uma conta ativa.', 409);
  return id;
}

async function classification(ctx: Context, value: unknown, kind: string, type?: string) {
  const id = validId(value, true);
  if (!id) return null;
  const [row] = await ctx.tx.select().from(financeClassifications).where(and(
    eq(financeClassifications.organizationId, ctx.user.organizationId), eq(financeClassifications.id, id),
    eq(financeClassifications.kind, kind),
  )).limit(1);
  if (!row || (type && row.financialType !== type)) throw new FinanceError('Classificação incompatível com este lançamento ou empresa.');
  return row;
}

async function entry(ctx: Context, rawId: unknown) {
  const id = validId(rawId)!;
  const org = ctx.user.organizationId;
  const [row] = await ctx.tx.select().from(financialTransactions).where(transactionScope(org, id)).limit(1).for('update');
  if (!row) throw new FinanceError('Lançamento não encontrado.', 404);
  const [[details], [linked]] = await Promise.all([
    ctx.tx.select().from(financeEntryDetails).where(detailScope(org, id)).limit(1),
    subscriptionEntryLink(ctx.tx, org, id),
  ]);
  const subscription = Boolean(linked || (row.clientId && isSubscriptionCharge(row)));
  return { row, details, subscription };
}

async function append(ctx: Context, values: LedgerInput, details: Partial<FinanceDetail>) {
  const organizationId = ctx.user.organizationId;
  const [created] = await ctx.tx.insert(financialTransactions).values({
    ...values, organizationId, createdBy: ctx.user.id, createdAt: ctx.at,
  }).$returningId();
  await ctx.tx.insert(financeEntryDetails).values({
    ...details, transactionId: created.id, organizationId, operationId: ctx.operationId,
  });
  if (isOperationalPayment(values)) await queueOperationalPayment(ctx.tx, organizationId, created.id, ctx.at);
  return created.id;
}

async function ensureDetails(ctx: Context, transactionId: number) {
  await ctx.tx.insert(financeEntryDetails).values({ transactionId, organizationId: ctx.user.organizationId })
    .onDuplicateKeyUpdate({ set: { transactionId } });
}

async function classifyValues(ctx: Context, body: Form, type: string) {
  const [category, costCenter, supplier] = await Promise.all([
    classification(ctx, body.categoryId, 'category', type),
    classification(ctx, body.costCenterId, 'cost_center'),
    classification(ctx, body.supplierId, 'supplier'),
  ]);
  if (supplier && type === 'income') throw new FinanceError('Vincule fornecedores somente às saídas financeiras.');
  return {
    category: category?.name ?? field(body.category, 100, 'categoria'),
    fields: { categoryId: category?.id ?? null, costCenterId: costCenter?.id ?? null, supplierId: supplier?.id ?? null },
  };
}

type Allocation = { date: string; principal: number };
async function allocationHistory(ctx: Context, obligationId: number): Promise<Allocation[]> {
  const records = await ctx.tx.select({
    date: financialTransactions.settledDate, due: financialTransactions.transactionDate,
    principal: financeEntryDetails.principalCents, source: financialTransactions.source,
  }).from(financeEntryDetails).innerJoin(financialTransactions, eq(financeEntryDetails.transactionId, financialTransactions.id))
    .where(and(eq(financeEntryDetails.organizationId, ctx.user.organizationId), eq(financeEntryDetails.obligationId, obligationId),
      eq(financialTransactions.organizationId, ctx.user.organizationId), eq(financialTransactions.status, 'realized')));
  return records.map(row => ({ date: row.date || row.due, principal: row.principal * allocationSign(row) }));
}

function verifyAllocation(history: Allocation[], allocation: Allocation, titleCents: number) {
  const finalBalance = titleCents - history.reduce((total, item) => total + item.principal, 0);
  if (allocation.principal > finalBalance) throw new FinanceError('A baixa supera o saldo em aberto. Atualize o lançamento.', 409);
  const daily = new Map<string, number>();
  for (const row of [...history, allocation]) daily.set(row.date, (daily.get(row.date) ?? 0) + row.principal);
  let accrued = 0;
  for (const [, change] of [...daily].sort(([a], [b]) => a.localeCompare(b))) {
    accrued += change;
    if (accrued < 0 || accrued > titleCents) throw new FinanceError('A data informada conflita com uma baixa ou um estorno do histórico.', 409);
  }
}

async function record(ctx: Context, body: Form, action: string, appLicense = false, trackTarget = appLicense) {
  const type = str(body.type);
  const planned = action !== 'postMovement';
  if (!isFinancialType(type) || (planned && !['income', 'expense', 'cost', 'investment'].includes(type))) {
    throw new FinanceError('Tipo financeiro inválido.');
  }
  const description = field(body.description, 260, 'descrição');
  const cents = centsField(body.amount, 'Valor');
  const issueDate = dateField(body.issueDate, 'Emissão');
  const competenceDate = dateField(body.competenceDate, 'Competência');
  const date = dateField(body.transactionDate, planned ? 'Vencimento' : 'Data da movimentação', planned ? undefined : ctx.today);
  if (date < issueDate) throw new FinanceError('A data do lançamento deve ser igual ou posterior à emissão.');
  const clientId = validId(body.clientId, true);
  if (clientId) {
    const [client] = await ctx.tx.select({ id: clients.id }).from(clients).where(and(
      eq(clients.organizationId, ctx.user.organizationId), eq(clients.id, clientId),
    )).limit(1);
    if (!client || type !== 'income') throw new FinanceError('Vincule apenas receitas a clientes desta empresa.');
  }
  const preferredCategory = action === 'postMovement' && type === 'investment' && !body.categoryId && body.category === appInvestmentCategory
    ? await appCategory(ctx, appInvestmentCategory, type) : null;
  const { category, fields } = await classifyValues(ctx, preferredCategory ? { ...body, categoryId: preferredCategory } : body, type);
  if (clientId && isSubscriptionCharge({ source: 'manual', category })) {
    throw new FinanceError('Registre mensalidades na assinatura do cliente para aplicar a cobertura e evitar duplicidade.');
  }
  const scheme = str(body.schedule) || 'single';
  if (scheme !== 'single' && scheme !== 'installments' && scheme !== 'recurring') throw new FinanceError('Programação inválida.');
  if ((!planned || action === 'revise') && scheme !== 'single') throw new FinanceError('Selecione uma única ocorrência.');
  const count = scheme === 'single' ? 1 : Number(body.count);
  const interval = scheme === 'single' ? 1 : Number(body.interval);
  if (!Number.isInteger(count) || count < 1 || count > 60 || (scheme !== 'single' && count < 2)
    || !Number.isInteger(interval) || interval < 1 || interval > 12 || (scheme === 'installments' && cents < count)) {
    throw new FinanceError('Informe de 2 a 60 ocorrências, intervalo de 1 a 12 meses e pelo menos um centavo por parcela.');
  }
  const schedule = buildSchedule({ cents, issueDate, competenceDate, dueDate: date, mode: scheme, count, interval });
  const accountId = planned ? null : await account(ctx, body.accountId);
  if (action === 'revise') {
    const { row, subscription } = await entry(ctx, body.id);
    if (row.source === financeSources.appLicense && !appLicense) throw new FinanceError('Edite a cobrança da licença no dispositivo do cliente.', 409);
    if (row.status !== 'planned' || subscription || (await allocationHistory(ctx, row.id)).length) {
      throw new FinanceError('Somente títulos em aberto e sem histórico de baixas podem ser editados.', 409);
    }
    await ctx.tx.update(financialTransactions).set({ type, description, category, clientId, amount: cents / 100, transactionDate: date })
      .where(transactionScope(ctx.user.organizationId, row.id));
    await ensureDetails(ctx, row.id);
    await ctx.tx.update(financeEntryDetails).set({ ...fields, issueDate, competenceDate }).where(detailScope(ctx.user.organizationId, row.id));
    return row.id;
  }
  let titleId: number | null = null;
  for (const [index, item] of schedule.entries()) {
    titleId = await append(ctx, {
      clientId, type, category, description: count > 1 ? description + ' · ' + (index + 1) + '/' + count : description,
      amount: item.cents / 100, transactionDate: dateField(item.dueDate, 'Vencimento'),
      settledDate: planned ? null : date, status: planned ? 'planned' : 'realized',
      source: appLicense ? financeSources.appLicense : planned ? financeSources.obligation : financeSources.movement,
    }, { ...fields, accountId, issueDate: item.issueDate, competenceDate: item.competenceDate });
  }
  return trackTarget ? titleId : null;
}

export async function applyDocumentLedgerAction(ctx: Context, body: Form, mode: string) {
  switch (mode) {
    case 'schedule':
    case 'postMovement':
      return (await record(ctx, body, mode, false, true))!;
    case 'settle':
      return (await settleOrCancel(ctx, body, false))!;
    case 'link':
      return (await entry(ctx, body.id)).row.id;
    default:
      throw new FinanceError('Selecione como usar o comprovante.');
  }
}

export function createDocumentSupplier(ctx: Context, name: string, taxId: string) {
  return manageClassification(ctx, { kind: 'supplier', name, reference: taxId });
}

async function settleOrCancel(ctx: Context, body: Form, cancel: boolean) {
  const { row, details, subscription } = await entry(ctx, body.id);
  if (row.status !== 'planned' || subscription) {
    throw new FinanceError(subscription ? 'Conclua esta cobrança pela assinatura do cliente.' : 'Este título já foi encerrado.', 409);
  }
  const history = await allocationHistory(ctx, row.id);
  if (cancel) {
    field(body.reason, 250, 'motivo');
    if (history.reduce((total, item) => total + item.principal, 0) !== 0) {
      throw new FinanceError('Estorne as baixas ativas antes de cancelar o título.', 409);
    }
    await ctx.tx.update(financialTransactions).set({ status: 'cancelled' }).where(transactionScope(ctx.user.organizationId, row.id));
    await ensureDetails(ctx, row.id);
    await ctx.tx.update(financeEntryDetails).set({ cancelledOn: ctx.today }).where(detailScope(ctx.user.organizationId, row.id));
    return row.id;
  }
  const date = dateField(body.transactionDate, 'Data da baixa', ctx.today);
  if (details?.issueDate && date < details.issueDate) throw new FinanceError('A baixa deve ocorrer a partir da emissão do título.');
  const principalCents = centsField(body.principal, 'Principal');
  const interestCents = centsField(body.interest || '0', 'Juros', true);
  const penaltyCents = centsField(body.penalty || '0', 'Multa', true);
  const discountCents = centsField(body.discount || '0', 'Desconto', true);
  const cents = principalCents + interestCents + penaltyCents - discountCents;
  if (cents < 0 || cents > maxFinanceCents) throw new FinanceError('O valor líquido da baixa está fora do intervalo permitido.');
  verifyAllocation(history, { date, principal: principalCents }, ledgerCents(row.amount));
  const accountId = await account(ctx, body.accountId);
  if (row.source === financeSources.appLicense) {
    const method = licensePaymentMethod(body.paymentMethod);
    if (!method) throw new FinanceError('Selecione a forma de pagamento da licença.');
    await ctx.tx.update(deviceAppLicenses).set({ paymentMethod: method }).where(and(
      eq(deviceAppLicenses.organizationId, ctx.user.organizationId), eq(deviceAppLicenses.titleId, row.id),
    ));
  }
  await ensureDetails(ctx, row.id);
  return append(ctx, {
    type: row.type, category: row.category, clientId: row.clientId,
    description: ('Baixa · ' + row.description).slice(0, 300), amount: cents / 100,
    transactionDate: date, settledDate: date, status: 'realized',
    source: row.source === financeSources.appLicense ? financeSources.appLicenseSettlement : financeSources.settlement,
  }, {
    accountId, categoryId: details?.categoryId, costCenterId: details?.costCenterId, supplierId: details?.supplierId,
    obligationId: row.id, principalCents, interestCents, penaltyCents, discountCents,
  });
}

async function reverse(ctx: Context, body: Form, fromSubscription = false) {
  const { row, details, subscription } = await entry(ctx, body.id);
  if (row.status !== 'realized' || subscription !== fromSubscription || details?.reversesId || row.source === financeSources.adjustment) {
    throw new FinanceError('Este item tem um fluxo próprio ou já é um estorno.', 409);
  }
  const org = ctx.user.organizationId;
  const [prior] = await ctx.tx.select({ id: financeEntryDetails.transactionId }).from(financeEntryDetails)
    .where(and(eq(financeEntryDetails.organizationId, org), eq(financeEntryDetails.reversesId, row.id))).limit(1);
  if (prior) throw new FinanceError('Este lançamento já foi estornado.', 409);
  const date = dateField(body.transactionDate, 'Data do estorno', ctx.today);
  if (date < (row.settledDate || row.transactionDate)) throw new FinanceError('O estorno deve ocorrer a partir da data da baixa.');
  const reason = field(body.reason, 250, 'motivo');
  if (row.type === 'transfer') {
    if (!details?.operationId) throw new FinanceError('O vínculo da transferência não foi encontrado.', 409);
    const legs = await ctx.tx.select({
      id: financialTransactions.id, amount: financialTransactions.amount, source: financialTransactions.source,
      accountId: financeEntryDetails.accountId,
    }).from(financeEntryDetails).innerJoin(financialTransactions, eq(financeEntryDetails.transactionId, financialTransactions.id))
      .where(and(eq(financeEntryDetails.organizationId, org), eq(financeEntryDetails.operationId, details.operationId),
        eq(financialTransactions.organizationId, org), eq(financialTransactions.type, 'transfer'), eq(financialTransactions.status, 'realized')));
    const from = legs.find(leg => leg.source === financeSources.transferOut);
    const to = legs.find(leg => leg.source === financeSources.transferIn);
    if (legs.length !== 2 || !from || !to || from.amount !== to.amount) throw new FinanceError('A transferência não tem duas pontas válidas.', 409);
    const values = {
      type: 'transfer', category: row.category, description: 'Estorno · ' + reason, amount: from.amount,
      transactionDate: date, settledDate: date, status: 'realized',
    };
    const id = await append(ctx, { ...values, source: financeSources.transferOut }, { accountId: to.accountId, reversesId: to.id });
    await append(ctx, { ...values, source: financeSources.transferIn }, { accountId: from.accountId, reversesId: from.id });
    return id;
  }
  await ensureDetails(ctx, row.id);
  return append(ctx, {
    type: row.type, category: row.category, clientId: row.clientId, description: 'Estorno · ' + reason,
    amount: row.amount, transactionDate: date, settledDate: date, status: 'realized',
    source: row.source === financeSources.appLicenseSettlement ? financeSources.appLicenseReversal : financeSources.reversal,
  }, {
    accountId: details?.accountId, categoryId: details?.categoryId, costCenterId: details?.costCenterId, supplierId: details?.supplierId,
    obligationId: details?.obligationId, principalCents: details?.principalCents, interestCents: details?.interestCents,
    penaltyCents: details?.penaltyCents, discountCents: details?.discountCents, reversesId: row.id,
  });
}

async function manageAccount(ctx: Context, body: Form) {
  const name = field(body.name, 100, 'nome');
  if (name.toLocaleLowerCase('pt-BR') === generalAccount.name.toLocaleLowerCase('pt-BR')) throw new FinanceError('Use outro nome para distinguir esta conta do caixa geral.');
  const kind = str(body.kind);
  if (kind !== 'bank' && kind !== 'cash') throw new FinanceError('Selecione banco ou caixa.');
  const id = validId(body.id, true);
  if (id) {
    await storedAccount(ctx, id);
    await ctx.tx.update(financeAccounts).set({ name, kind }).where(accountScope(ctx.user.organizationId, id));
    return id;
  }
  const cents = centsField(body.amount || '0', 'Saldo inicial', true, true);
  const date = dateField(body.transactionDate, 'Data do saldo inicial', ctx.today);
  const [created] = await ctx.tx.insert(financeAccounts).values({ organizationId: ctx.user.organizationId, name, kind }).$returningId();
  if (cents) await append(ctx, {
    type: cents < 0 ? 'withdrawal' : 'contribution', category: 'Saldo inicial de conta', description: 'Saldo inicial · ' + name,
    amount: Math.abs(cents) / 100, transactionDate: date, settledDate: date, status: 'realized', source: financeSources.opening,
  }, { accountId: created.id });
  return created.id;
}

async function setAccountArchived(ctx: Context, body: Form, archive: boolean) {
  const id = validId(body.id)!;
  const existing = await storedAccount(ctx, id);
  const archivedAt = archive ? existing.archivedAt ?? ctx.at : null;
  if (archivedAt !== existing.archivedAt) {
    await ctx.tx.update(financeAccounts).set({ archivedAt }).where(accountScope(ctx.user.organizationId, id));
  }
  return id;
}

const accountHasMovements = 'Esta conta tem lançamentos vinculados. Você pode arquivá-la para preservar o histórico.';

async function deleteAccount(ctx: Context, body: Form) {
  const id = validId(body.id)!;
  await storedAccount(ctx, id);
  const [movement] = await ctx.tx.select({ id: financeEntryDetails.transactionId }).from(financeEntryDetails)
    .where(eq(financeEntryDetails.accountId, id)).limit(1);
  if (movement) throw new FinanceError(accountHasMovements, 409);
  await ctx.tx.delete(financeAccounts).where(accountScope(ctx.user.organizationId, id));
  return id;
}

async function manageClassification(ctx: Context, body: Form) {
  const kind = str(body.kind);
  if (!['category', 'cost_center', 'supplier'].includes(kind)) throw new FinanceError('Cadastro inválido.');
  const name = field(body.name, 100, 'nome');
  const reference = field(body.reference, 191, 'referência', true);
  const current = await classification(ctx, body.id, kind);
  if (current) {
    await ctx.tx.update(financeClassifications).set({ name, reference }).where(and(
      eq(financeClassifications.id, current.id), eq(financeClassifications.organizationId, ctx.user.organizationId),
    ));
    return current.id;
  }
  const financialType = kind === 'category' ? str(body.type) : '';
  if (kind === 'category' && !isFinancialType(financialType)) throw new FinanceError('Selecione o tipo financeiro da categoria.');
  const parent = kind === 'category' ? await classification(ctx, body.parentId, kind, financialType) : null;
  const [created] = await ctx.tx.insert(financeClassifications).values({
    organizationId: ctx.user.organizationId, kind, name, financialType, parentId: parent?.id ?? 0, reference,
  }).$returningId();
  return created.id;
}

async function transfer(ctx: Context, body: Form) {
  const [from, to] = await Promise.all([account(ctx, body.fromAccountId), account(ctx, body.toAccountId)]);
  if (from === to) throw new FinanceError('Origem e destino precisam ser contas diferentes.');
  const cents = centsField(body.amount, 'Valor');
  const date = dateField(body.transactionDate, 'Data da transferência', ctx.today);
  const description = field(body.description, 260, 'descrição');
  const base = {
    type: 'transfer', category: 'Transferência entre contas', description, amount: cents / 100,
    transactionDate: date, settledDate: date, status: 'realized',
  };
  const id = await append(ctx, { ...base, source: financeSources.transferOut }, { accountId: from });
  await append(ctx, { ...base, source: financeSources.transferIn }, { accountId: to });
  return id;
}

async function reconcile(ctx: Context, body: Form) {
  const { row, details } = await entry(ctx, body.id);
  if (row.status !== 'realized') throw new FinanceError('Somente movimentações realizadas podem ser conciliadas.', 409);
  const undo = body.undo === true;
  if (Boolean(details?.reconciledOn) !== undo) throw new FinanceError('A situação da conciliação mudou. Atualize o lançamento.', 409);
  const date = undo ? null : dateField(body.transactionDate, 'Data do extrato', ctx.today);
  if (date && date < (row.settledDate || row.transactionDate)) throw new FinanceError('A data do extrato antecede a movimentação.');
  const reference = field(body.reference, 191, undo ? 'motivo da reabertura' : 'referência do extrato');
  await ensureDetails(ctx, row.id);
  await ctx.tx.update(financeEntryDetails).set({ reconciledOn: date, reconciliationReference: undo ? null : reference })
    .where(detailScope(ctx.user.organizationId, row.id));
  return row.id;
}

async function adjustBalance(ctx: Context, body: Form) {
  const accountId = await account(ctx, body.accountId);
  const target = centsField(body.amount, 'Saldo no extrato', true, true);
  const date = dateField(body.transactionDate, 'Data do ajuste', ctx.today);
  const reason = field(body.reason, 250, 'motivo do ajuste');
  const ledger = await loadFinanceLedger(ctx.user.organizationId, ctx.today, ctx.tx);
  const recorded = cashLines(ledger.entries).reduce((total, line) =>
    (line.entry.details?.accountId ?? null) === accountId && line.date <= date ? total + line.cashDelta : total, 0);
  const difference = target - recorded;
  if (!difference) return null;
  if (Math.abs(difference) > maxFinanceCents) throw new FinanceError('O ajuste excede o limite monetário do lançamento.');
  return append(ctx, {
    type: difference > 0 ? 'income' : 'expense', category: 'Conciliação de saldo',
    description: 'Ajuste · ' + reason, amount: Math.abs(difference) / 100, transactionDate: date,
    settledDate: date, status: 'realized', source: financeSources.adjustment,
  }, { accountId, reconciledOn: date, reconciliationReference: reason.slice(0, 191) });
}

async function attach(ctx: Context, body: Form) {
  const { row } = await entry(ctx, body.id);
  const name = field(body.name, 191, 'nome do arquivo');
  const encoded = str(body.bytes);
  const types: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
  const mime = types[name.split('.').pop()?.toLowerCase() ?? ''];
  if (!mime || !encoded || encoded.length > Math.ceil(maxReceiptBytes / 3) * 4 || !/^[A-Za-z\d+/]+={0,2}$/.test(encoded)) {
    throw new FinanceError('Envie um comprovante PDF, PNG ou JPEG de até 1,5 MB.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  const header = bytes.subarray(0, 8).toString('hex');
  const valid = mime === 'application/pdf' ? header.startsWith('255044462d')
    : mime === 'image/png' ? header === '89504e470d0a1a0a' : header.startsWith('ffd8ff');
  if (!valid || bytes.length > maxReceiptBytes) throw new FinanceError('O conteúdo do arquivo não corresponde ao formato informado.');
  const organizationId = ctx.user.organizationId;
  const where = and(eq(financeReceipts.organizationId, organizationId), eq(financeReceipts.transactionId, row.id));
  const prior = await ctx.tx.select({ id: financeReceipts.id, hash: financeReceipts.sha256 }).from(financeReceipts).where(where);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const matching = prior.find(item => item.hash === sha256);
  if (matching) return row.id;
  if (prior.length >= 5) throw new FinanceError('Cada lançamento aceita até cinco comprovantes.', 409);
  await ensureDetails(ctx, row.id);
  await ctx.tx.insert(financeReceipts).values({ organizationId, transactionId: row.id, name, mime, sha256, bytes });
  return row.id;
}

async function reclassify(ctx: Context, body: Form) {
  const { row, details } = await entry(ctx, body.id);
  if (!isFinancialType(row.type) || row.source === financeSources.adjustment) throw new FinanceError('Esta movimentação tem classificação própria.');
  if (details?.obligationId || details?.reversesId) throw new FinanceError('Altere a classificação no lançamento de origem.');
  const { fields } = await classifyValues(ctx, { ...body, category: row.category }, row.type);
  await ensureDetails(ctx, row.id);
  await ctx.tx.update(financeEntryDetails).set(fields).where(detailScope(ctx.user.organizationId, row.id));
  // Apply classification to the title's already-posted payments and reversals, keeping ledger values unchanged.
  await ctx.tx.update(financeEntryDetails).set(fields).where(and(
    eq(financeEntryDetails.organizationId, ctx.user.organizationId), eq(financeEntryDetails.obligationId, row.id),
  ));
  await ctx.tx.update(financeEntryDetails).set(fields).where(and(
    eq(financeEntryDetails.organizationId, ctx.user.organizationId), eq(financeEntryDetails.reversesId, row.id),
  ));
  return row.id;
}

async function appCategory(ctx: Context, name: string, type: string) {
  const fields = { organizationId: ctx.user.organizationId, kind: 'category', financialType: type, parentId: 0, name };
  const [existing] = await ctx.tx.select({ id: financeClassifications.id }).from(financeClassifications).where(and(
    eq(financeClassifications.organizationId, fields.organizationId), eq(financeClassifications.kind, fields.kind),
    eq(financeClassifications.financialType, type), eq(financeClassifications.parentId, 0), eq(financeClassifications.name, name),
  )).limit(1);
  if (existing) return existing.id;
  const [created] = await ctx.tx.insert(financeClassifications).values(fields).$returningId();
  return created.id;
}

export async function saveAppLicenseTitle(ctx: Context, input: {
  titleId?: number; clientId: number; description: string; amountCents: number; activatedOn: string; dueOn: string; paidOn: string | null;
}) {
  const categoryId = await appCategory(ctx, appRevenueCategory, 'income');
  const issueDate = [input.activatedOn, input.dueOn, input.paidOn ?? ctx.today, ctx.today].sort((a, b) => a.localeCompare(b))[0];
  return record(ctx, {
    id: input.titleId, type: 'income', categoryId, clientId: input.clientId, description: input.description,
    amount: input.amountCents / 100, issueDate, competenceDate: input.activatedOn, transactionDate: input.dueOn,
  }, input.titleId ? 'revise' : 'schedule', true);
}

export async function settleAppLicenseTitle(ctx: Context, id: number, principalCents: number, date: string, accountId: string, method: string) {
  return settleOrCancel(ctx, { id, principal: principalCents / 100, transactionDate: date, accountId, paymentMethod: method }, false);
}

export async function cancelAppLicenseTitle(ctx: Context, id: number) {
  return settleOrCancel(ctx, { id, reason: 'Licença alterada para isenta no cadastro.' }, true);
}

async function linkAppExpense(ctx: Context, body: Form) {
  const { row, details } = await entry(ctx, body.id);
  if (row.status !== 'realized' || !['investment', 'cost', 'expense'].includes(row.type)
    || row.source === financeSources.adjustment || details?.reversesId
    || (body.purpose !== 'investment' && body.purpose !== 'cost')) {
    throw new FinanceError('Selecione uma movimentação realizada de investimento, custo ou despesa.');
  }
  const targetId = details?.obligationId ?? row.id;
  const targetDetails = targetId === row.id ? details : (await entry(ctx, targetId)).details;
  const categoryId = await appCategory(ctx, body.purpose === 'investment' ? appInvestmentCategory : appCostCategory, row.type);
  return reclassify(ctx, { id: targetId, categoryId, costCenterId: targetDetails?.costCenterId, supplierId: targetDetails?.supplierId });
}

const handlers: Record<string, (context: Context, body: Form) => Promise<number | null>> = {
  schedule: (ctx, body) => record(ctx, body, 'schedule'),
  revise: (ctx, body) => record(ctx, body, 'revise'),
  postMovement: (ctx, body) => record(ctx, body, 'postMovement'),
  settle: (ctx, body) => settleOrCancel(ctx, body, false),
  cancel: (ctx, body) => settleOrCancel(ctx, body, true),
  reverse, account: manageAccount, classification: manageClassification, transfer, reconcile, adjustBalance, attach, reclassify, linkAppExpense,
  archiveAccount: (ctx, body) => setAccountArchived(ctx, body, true),
  restoreAccount: (ctx, body) => setAccountArchived(ctx, body, false),
  deleteAccount,
};
const catalogActions = new Set(['account', 'classification', 'archiveAccount', 'restoreAccount', 'deleteAccount']);
const actionsWithPayment = new Set(['postMovement', 'settle', 'document_postMovement', 'document_settle']);

export async function lockFinanceOrganization(tx: FinanceTx, organizationId: number) {
  await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, organizationId)).for('update');
}

// Call after the organization's financial lock, including when the customer form owns the transaction.
export async function saveFinanceOperation(
  tx: FinanceTx, user: SessionUser, body: Form, run: (ctx: Context) => Promise<number | null>, options: { notify?: boolean } = {},
) {
  const requestId = str(body.requestId);
  const action = str(body.action);
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new FinanceError('Operação inválida. Atualize a página e tente novamente.');
  }
  const requestHash = createHash('sha256').update(JSON.stringify(Object.entries(body).sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
  const at = new Date().toISOString();
  const [previous] = await tx.select().from(financeOperations).where(and(
    eq(financeOperations.organizationId, user.organizationId), eq(financeOperations.requestId, requestId),
  )).limit(1);
  if (previous) {
    if (previous.requestHash !== requestHash) throw new FinanceError('Identificador já usado em outra operação.', 409);
    return { operationId: previous.id, replayed: true };
  }
  const [created] = await tx.insert(financeOperations).values({
    organizationId: user.organizationId, requestId, requestHash, action, createdAt: at,
  }).$returningId();
  const target = await run({ tx, user, operationId: created.id, today: saoPauloDateKey(), at });
  if (target && !catalogActions.has(action)) {
    await tx.update(financeOperations).set({ targetTransactionId: target }).where(eq(financeOperations.id, created.id));
  }
  const detail = str(body.reason) || str(body.reference) || str(body.description) || str(body.name);
  const method = licensePaymentMethod(body.paymentMethod);
  const [payment] = target && actionsWithPayment.has(action) ? await tx.select({ id: operationalPaymentOutbox.transactionId })
    .from(operationalPaymentOutbox).where(and(
      eq(operationalPaymentOutbox.organizationId, user.organizationId), eq(operationalPaymentOutbox.transactionId, target),
    )).limit(1) : [];
  await writeAudit(user, 'finance_' + action, 'finance_operation', created.id,
    [target ? '#' + target : '', detail, method ? paymentMethods[method] : ''].filter(Boolean).join(' · '), tx,
    { notify: options.notify !== false && !payment });
  return { operationId: created.id, replayed: false };
}

export async function reverseSubscriptionReceipt(tx: FinanceTx, user: SessionUser, id: number, reason: string, requestId: string) {
  const body = { id, reason, requestId, action: 'reverse', origin: 'subscription' };
  const { operationId } = await saveFinanceOperation(tx, user, body, ctx =>
    reverse(ctx, { ...body, transactionDate: ctx.today }, true), { notify: false });
  const [result] = await tx.select({ id: financeOperations.targetTransactionId }).from(financeOperations)
    .where(and(eq(financeOperations.organizationId, user.organizationId), eq(financeOperations.id, operationId))).limit(1);
  if (!result?.id) throw new FinanceError('O lançamento de estorno da assinatura não foi encontrado.', 409);
  return result.id;
}

export async function runFinanceAction(user: SessionUser, body: Form) {
  const action = str(body.action);
  if (!Object.hasOwn(handlers, action)) throw new FinanceError('Operação financeira inválida.');
  try {
    return await getDb().transaction(async tx => {
      await lockFinanceOrganization(tx, user.organizationId);
      return saveFinanceOperation(tx, user, body, ctx => handlers[action](ctx, body));
    });
  } catch (error) {
    const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : error;
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
    if (code === 'ER_DUP_ENTRY') {
      throw new FinanceError('Já existe um registro com os mesmos dados nesta empresa.', 409);
    }
    if (action === 'deleteAccount' && code === 'ER_ROW_IS_REFERENCED_2') throw new FinanceError(accountHasMovements, 409);
    throw error;
  }
}
