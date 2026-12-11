import { and, desc, eq, inArray } from 'drizzle-orm';
import { ensureAppLicenseSchema, ensureClientDevicesSchema, ensureEnterpriseFinanceSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema, getDb, type Database } from '@/db';
import { clientDevices, clients, deviceAppLicenses, financeEntryDetails, financialTransactions } from '@/db/schema';
import type { SessionUser } from '@/lib/auth';
import { addDaysToDateKey, saoPauloDateKey } from '@/lib/business-date';
import { appLicenseAlertDays, sameLicenseApp, type AppLicense, type AppLicenseAlert, type parseAppLicenseDraft } from '@/lib/app-license';
import { allocationSign, ledgerCents } from '@/lib/enterprise-finance';
import { cancelAppLicenseTitle, FinanceError, saveAppLicenseTitle, saveFinanceOperation, settleAppLicenseTitle } from '@/lib/finance-actions';
import type { FinanceTx } from '@/lib/finance-ledger';

type AppLicenseCommand = ReturnType<typeof parseAppLicenseDraft>;
type Reader = Database | FinanceTx;

export async function ensureAppLicenseBilling() {
  return (await Promise.all([
    ensureAppLicenseSchema(), ensureClientDevicesSchema(), ensureEnterpriseFinanceSchema(),
    ensureFinancialPlanningSchema(), ensureSubscriptionBillingSchema(),
  ])).every(Boolean);
}

async function readLicenses(db: Reader, org: number, deviceId?: number) {
  return db.select({
    id: deviceAppLicenses.id, clientId: deviceAppLicenses.clientId, deviceId: deviceAppLicenses.deviceId,
    app: deviceAppLicenses.app, activatedOn: deviceAppLicenses.activatedOn, expiresOn: deviceAppLicenses.expiresOn, createdAt: deviceAppLicenses.createdAt,
    titleId: deviceAppLicenses.titleId, paymentMethod: deviceAppLicenses.paymentMethod,
    titleStatus: financialTransactions.status, amount: financialTransactions.amount, dueOn: financialTransactions.transactionDate,
    currentApp: clientDevices.app, tv: clientDevices.tv, location: clientDevices.location, clientName: clients.name,
  }).from(deviceAppLicenses)
    .innerJoin(clientDevices, and(eq(clientDevices.id, deviceAppLicenses.deviceId),
      eq(clientDevices.organizationId, org), eq(clientDevices.clientId, deviceAppLicenses.clientId)))
    .innerJoin(clients, and(eq(clients.id, deviceAppLicenses.clientId), eq(clients.organizationId, org)))
    .leftJoin(financialTransactions, and(eq(financialTransactions.id, deviceAppLicenses.titleId), eq(financialTransactions.organizationId, org)))
    .where(and(eq(deviceAppLicenses.organizationId, org), deviceId === undefined ? undefined : eq(deviceAppLicenses.deviceId, deviceId)))
    .orderBy(desc(deviceAppLicenses.activatedOn), desc(deviceAppLicenses.id));
}

type LicenseRow = Awaited<ReturnType<typeof readLicenses>>[number];
const currentAppRows = (rows: LicenseRow[]) => rows.filter(row => sameLicenseApp(row.app, row.currentApp));

function latestPerDevice(rows: LicenseRow[]) {
  const latest = new Map<number, LicenseRow>();
  for (const row of rows) if (!latest.has(row.deviceId)) latest.set(row.deviceId, row);
  return [...latest.values()];
}

async function withPaymentState(db: Reader, org: number, rows: LicenseRow[]): Promise<AppLicense[]> {
  const ids = rows.flatMap(row => row.titleId === null ? [] : [row.titleId]);
  const payments = ids.length ? await db.select({
    id: financialTransactions.id, source: financialTransactions.source, date: financialTransactions.settledDate,
    titleId: financeEntryDetails.obligationId, principal: financeEntryDetails.principalCents,
    account: financeEntryDetails.accountId, reverses: financeEntryDetails.reversesId,
  }).from(financeEntryDetails)
    .innerJoin(financialTransactions, and(eq(financialTransactions.id, financeEntryDetails.transactionId),
      eq(financialTransactions.organizationId, org), eq(financialTransactions.status, 'realized')))
    .where(and(eq(financeEntryDetails.organizationId, org), inArray(financeEntryDetails.obligationId, ids)))
    .orderBy(desc(financialTransactions.settledDate), desc(financialTransactions.id)) : [];
  const totals = new Map<number, { paid: number; past: typeof payments[number][] }>();
  const reversed = new Set(payments.flatMap(payment => payment.reverses === null ? [] : [payment.reverses]));
  for (const payment of payments) {
    if (payment.titleId === null) continue;
    const state = totals.get(payment.titleId) ?? { paid: 0, past: [] };
    state.paid += payment.principal * allocationSign(payment);
    state.past.push(payment);
    totals.set(payment.titleId, state);
  }
  return rows.map(row => {
    const settlement = row.titleId ? totals.get(row.titleId) : undefined;
    const paid = settlement?.past.find(item => !item.reverses && !reversed.has(item.id));
    const amountCents = ledgerCents(row.amount ?? 0);
    const openCents = row.titleStatus === 'cancelled' ? 0 : Math.max(0, amountCents - (settlement?.paid ?? 0));
    const status = row.titleId === null ? 'exempt' : row.titleStatus === 'cancelled' ? 'cancelled' : openCents > 0 ? 'pending' : 'paid';
    return {
      id: row.id, deviceId: row.deviceId, app: row.app, titleId: row.titleId,
      activatedOn: row.activatedOn, expiresOn: row.expiresOn, dueOn: row.dueOn, amountCents, openCents, status,
      paymentMethod: row.paymentMethod, paidOn: paid?.date ?? null, accountId: paid?.account ?? null,
      hasPayments: Boolean(settlement?.past.length),
    };
  });
}

export async function readCurrentAppLicenses(organizationId: number) {
  return getDb().transaction(async tx => withPaymentState(tx, organizationId,
    latestPerDevice(currentAppRows(await readLicenses(tx, organizationId)))));
}

export async function readAppLicenseAlerts(organizationId: number): Promise<AppLicenseAlert[]> {
  if (!await ensureAppLicenseSchema() || !await ensureClientDevicesSchema()) return [];
  const today = saoPauloDateKey();
  const end = addDaysToDateKey(today, appLicenseAlertDays);
  const rows = currentAppRows(await readLicenses(getDb(), organizationId))
    .filter(row => row.activatedOn <= today && row.titleStatus !== 'cancelled');
  return latestPerDevice(rows).filter(row => row.expiresOn <= end)
    .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn))
    .map(row => ({
      id: row.id, clientId: row.clientId, clientName: row.clientName, app: row.app,
      device: [row.tv, row.location].filter(Boolean).join(' · '),
      expiresOn: row.expiresOn, expired: row.expiresOn <= today, activatedOn: row.activatedOn, createdAt: row.createdAt,
    }));
}

export async function applyAppLicense(tx: FinanceTx, user: SessionUser, clientId: number, deviceId: number, app: string, command: AppLicenseCommand) {
  if (!app) throw new FinanceError('Selecione o aplicativo antes de configurar a licença.');
  const org = user.organizationId;
  const scope = (id: number) => and(eq(deviceAppLicenses.id, id), eq(deviceAppLicenses.organizationId, org), eq(deviceAppLicenses.deviceId, deviceId));
  const description = ('Licença de ' + app + ' · dispositivo #' + deviceId + ' · ' + command.activatedOn + ' a ' + command.expiresOn).slice(0, 260);
  await saveFinanceOperation(tx, user, {
    ...command, intent: command.action, action: 'appLicense', clientId, deviceId, app, paymentMethod: command.method, description,
  }, async ctx => {
    const periods = currentAppRows(await readLicenses(tx, org, deviceId));
    const [latest] = periods;
    if ((latest?.id ?? null) !== command.expectedId) throw new FinanceError('A licença foi atualizada. Reabra o cadastro antes de salvar.', 409);
    const [current] = latest ? await withPaymentState(tx, org, [latest]) : [];
    if (command.action === 'receive') {
      if (!current?.titleId || current.status !== 'pending' || command.amountCents !== current.openCents
        || !command.paidOn || command.accountId === null) {
        throw new FinanceError('O saldo em aberto da licença mudou. Reabra o cadastro para conferir.', 409);
      }
      await settleAppLicenseTitle(ctx, current.titleId, current.openCents, command.paidOn, command.accountId, command.method);
      return current.titleId;
    }
    const revise = command.action === 'revise';
    if ((command.action === 'renew' && !current) || (command.action === 'configure' && current && current.status !== 'cancelled')
      || (revise && (!current || current.hasPayments || !['pending', 'exempt'].includes(current.status)))) {
      throw new FinanceError('Esta licença já tem um registro. Confira a situação ou inicie uma renovação.', 409);
    }
    if (command.action === 'renew' && current && command.activatedOn < current.expiresOn) {
      throw new FinanceError('A renovação deve começar na data de vencimento da licença atual ou depois.', 409);
    }
    const overlaps = periods.some(row => row.titleStatus !== 'cancelled' && (!revise || row.id !== current?.id)
      && command.activatedOn < row.expiresOn && command.expiresOn > row.activatedOn);
    if (overlaps) throw new FinanceError('O período já tem licença para este aplicativo. Inicie a renovação na data de vencimento ou depois.', 409);

    if (revise && command.mode === 'exempt' && current.titleId) await cancelAppLicenseTitle(ctx, current.titleId);
    const titleId = command.dueOn === null ? null : await saveAppLicenseTitle(ctx, {
      titleId: revise ? current?.titleId ?? undefined : undefined, clientId, description, amountCents: command.amountCents,
      activatedOn: command.activatedOn, dueOn: command.dueOn, paidOn: command.paidOn,
    });
    const values = { activatedOn: command.activatedOn, expiresOn: command.expiresOn, titleId, paymentMethod: command.method };
    if (revise && (!current.titleId || titleId !== null)) {
      await tx.update(deviceAppLicenses).set(values).where(scope(current.id));
    } else {
      await tx.insert(deviceAppLicenses).values({ ...values, organizationId: org, clientId, deviceId, app, createdAt: ctx.at });
    }
    if (titleId && command.paidOn && command.accountId !== null) {
      await settleAppLicenseTitle(ctx, titleId, command.amountCents, command.paidOn, command.accountId, command.method);
    }
    return titleId ?? (revise ? current.titleId : null);
  });
}
