import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { ensureEnterpriseFinanceSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema, getDb, withClientBillingLock, type Database } from '@/db';
import { clients, financeEntryDetails, financialTransactions } from '@/db/schema';
import { authErrorResponse, ensureSameOrigin, requireFinanceAccess, writeAudit, type SessionUser } from '@/lib/auth';
import { addDaysToDateKey, addMonthsToDateKey, isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { currentCoverage, isSubscriptionCharge } from '@/lib/subscription-billing';
import { loadClientBilling, subscriptionErrorResponse } from '@/lib/subscription-service';
import { SubscriptionError } from '@/lib/subscription-planning';
import { financeComparisonWindows, type FinanceComparison, type FinanceScope } from '@/lib/finance-comparison';
import { allocationSign, cashLines, isReceivable, ledgerCents, openTitles, readCents } from '@/lib/enterprise-finance';
import { FinanceError, runFinanceAction } from '@/lib/finance-actions';
import { loadFinanceLedger, type FinanceTx } from '@/lib/finance-ledger';
import { dispatchOperationalNotifications } from '@/lib/operational-push-after';
import { isOperationalPayment, queueOperationalPayment } from '@/lib/operational-payment-outbox';
import { subscriptionEntryLink } from '@/lib/subscription-events';

export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) => Response.json(data, { status });
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const yearPattern = /^\d{4}$/;
const textValue = (value: unknown) => typeof value === 'string' ? value : '';

type TransactionStatus = 'realized' | 'planned';
type TransactionType = 'income' | 'expense' | 'investment';

function periodBounds(searchParams: URLSearchParams) {
  const requestedScope = searchParams.get('scope');
  const scope: FinanceScope = requestedScope === 'day' || requestedScope === 'year' ? requestedScope : 'month';
  const today = saoPauloDateKey();
  const requestedPeriod = searchParams.get('period') ?? searchParams.get('month');
  if (scope === 'day') {
    const period = requestedPeriod && isDateKey(requestedPeriod) ? requestedPeriod : today;
    return { scope, period, start: period, next: addDaysToDateKey(period, 1) };
  }
  if (scope === 'year') {
    const period = requestedPeriod && yearPattern.test(requestedPeriod) ? requestedPeriod : today.slice(0, 4);
    return { scope, period, start: `${period}-01-01`, next: `${Number(period) + 1}-01-01` };
  }
  const period = requestedPeriod && monthPattern.test(requestedPeriod) ? requestedPeriod : today.slice(0, 7);
  return { scope, period, start: `${period}-01`, next: addMonthsToDateKey(`${period}-01`, 1) };
}

function isInPeriod(value: string | null, start: string, next: string) {
  return Boolean(value && value >= start && value < next);
}

function sumByType(rows: Array<{ type: string; amount: number; source?: string }>) {
  const cents = { income: 0, expense: 0, investment: 0 };
  for (const row of rows) {
    const type = row.type === 'cost' ? 'expense' : row.type;
    if (type === 'income' || type === 'expense' || type === 'investment') {
      cents[type] += ledgerCents(row.amount) * allocationSign({ source: row.source ?? '' });
    }
  }
  return { income: cents.income / 100, expense: cents.expense / 100, investment: cents.investment / 100 };
}

async function ownedClient(organizationId: number, clientId: number | null) {
  if (!clientId) return null;
  const [client] = await getDb().select({ id: clients.id, name: clients.name, amount: clients.amount })
    .from(clients)
    .where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId)))
    .limit(1);
  return client ?? null;
}

const transactionScope = (organizationId: number, id: number) => and(
  eq(financialTransactions.id, id), eq(financialTransactions.organizationId, organizationId),
);

async function changeTransaction(user: SessionUser, id: number, action: (tx: FinanceTx, entry: typeof financialTransactions.$inferSelect) => Promise<void>) {
  const db = getDb();
  const scope = transactionScope(user.organizationId, id);
  const [reference] = await db.select({ clientId: financialTransactions.clientId }).from(financialTransactions).where(scope).limit(1);
  if (!reference) throw new SubscriptionError('Lançamento não encontrado.', 404);
  const change = (executor: Database) => executor.transaction(async tx => {
    const [existing] = await tx.select().from(financialTransactions).where(scope).limit(1).for('update');
    if (!existing) throw new SubscriptionError('Lançamento não encontrado.', 404);
    if (existing.clientId !== reference.clientId) throw new SubscriptionError('O vínculo do lançamento mudou. Atualize o Financeiro.', 409);
    const [link] = await subscriptionEntryLink(tx, user.organizationId, id);
    const [details] = await tx.select({ id: financeEntryDetails.transactionId }).from(financeEntryDetails).where(and(
      eq(financeEntryDetails.organizationId, user.organizationId), eq(financeEntryDetails.transactionId, id),
    )).limit(1);
    if (link || details || existing.status === 'cancelled') {
      throw new SubscriptionError('Este lançamento faz parte do histórico de uma assinatura ou do fluxo financeiro auditado.', 409);
    }
    await action(tx, existing);
  });
  if (reference.clientId) await withClientBillingLock(user.organizationId, reference.clientId, change);
  else await change(db);
}

async function financeReady() {
  return (await Promise.all([
    ensureFinancialPlanningSchema(), ensureSubscriptionBillingSchema(), ensureEnterpriseFinanceSchema(),
  ])).every(Boolean);
}

export async function GET(request: Request) {
  try {
    const user = await requireFinanceAccess(request);
    if (!await financeReady()) return json({ error: 'Não foi possível preparar o planejamento financeiro.' }, 503);
    const bounds = periodBounds(new URL(request.url).searchParams);
    const today = saoPauloDateKey();
    const { entries: transactionRows, clientRows, subscriptionDues } = await getDb().transaction(tx =>
      loadFinanceLedger(user.organizationId, today, tx));
    const transactions = transactionRows.filter((row) => {
      const effectiveDate = row.status === 'realized' ? (row.settledDate || row.transactionDate) : row.transactionDate;
      return isInPeriod(effectiveDate, bounds.start, bounds.next);
    }).map(({ details, protected: locked, covered: _covered, ...row }) => ({
      ...row, immutable: row.status === 'cancelled' || locked || Boolean(details),
    }));
    const realizedAll = transactionRows.filter((row) => row.status === 'realized');
    const realizedPeriod = transactions.filter((row) => row.status === 'realized');
    const titles = openTitles(transactionRows, subscriptionDues, today, new Map()).filter(row => row.openCents > 0);
    const plannedPeriod = titles.flatMap(row => row.entry && isInPeriod(row.dueDate, bounds.start, bounds.next)
      ? [{ type: row.entry.type, amount: row.openCents / 100 }] : []);
    const ledgerTotals = sumByType(realizedAll);
    const realizedTotals = sumByType(realizedPeriod);
    const plannedTotals = sumByType(plannedPeriod);
    const windows = financeComparisonWindows(bounds, today);
    let comparison: FinanceComparison | null = null;
    if (windows) {
      const previous = realizedAll.filter(row => isInPeriod(row.settledDate || row.transactionDate, windows.previousStart, windows.previousEnd));
      const current = realizedPeriod.filter(row => (row.settledDate || row.transactionDate) < windows.currentEnd);
      if (previous.length && current.length) {
        comparison = {
          current: { start: bounds.start, end: addDaysToDateKey(windows.currentEnd, -1), totals: sumByType(current) },
          previous: { start: windows.previousStart, end: addDaysToDateKey(windows.previousEnd, -1), totals: sumByType(previous) },
          partial: windows.partial,
        };
      }
    }
    const toAccount = (row: typeof titles[number]) => ({
      id: row.entry ? 'transaction-' + row.id : row.id, transactionId: row.entry?.id,
      source: row.entry ? 'planned_transaction' : 'client_due', type: row.entry?.type,
      clientId: row.clientId, clientName: row.counterparty, description: row.description,
      dueDate: row.dueDate, amount: row.openCents / 100, overdue: row.overdue,
    });
    const receivables = titles.filter(isReceivable).map(toAccount);
    const payables = titles.filter(row => !isReceivable(row)).map(toAccount);
    const inScopeOrOverdue = <T extends { dueDate: string; overdue: boolean }>(row: T) => row.overdue || isInPeriod(row.dueDate, bounds.start, bounds.next);
    const scopedReceivables = receivables.filter(inScopeOrOverdue);
    const scopedPayables = payables.filter(inScopeOrOverdue);
    const currentBalance = cashLines(transactionRows).filter(line => line.date <= today)
      .reduce((total, line) => total + line.cashDelta, 0) / 100;
    const sumAccounts = (rows: Array<{ amount: number }>) => rows.reduce((total, row) => total + ledgerCents(row.amount), 0) / 100;
    const receivable = sumAccounts(receivables);
    const payable = sumAccounts(payables);

    return json({
      ...bounds,
      transactions,
      clients: clientRows.map(({ id, name, amount, dueDate }) => ({ id, name, amount, dueDate })),
      accounts: { receivable: scopedReceivables, payable: scopedPayables },
      comparison,
      summary: {
        ledger: ledgerTotals,
        realized: realizedTotals,
        planned: plannedTotals,
        currentBalance,
        receivable,
        payable,
        projectedBalance: currentBalance + receivable - payable,
        overdueReceivable: sumAccounts(receivables.filter(row => row.overdue)),
        overduePayable: sumAccounts(payables.filter(row => row.overdue)),
      },
    });
  } catch (error) {
    return authErrorResponse(error) ?? json({ error: error instanceof Error ? error.message : 'Falha ao carregar o financeiro.' }, 500);
  }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireFinanceAccess(request);
    if (!await financeReady()) return json({ error: 'Não foi possível preparar o planejamento financeiro.' }, 503);
    const body = await request.json() as Record<string, unknown>;
    const action = textValue(body.action);
    const db = getDb();

    if (action === 'createTransaction' || action === 'updateTransaction') {
      const id = Number(body.id);
      const type = textValue(body.type) as TransactionType;
      const status = (textValue(body.status) || 'realized') as TransactionStatus;
      const category = textValue(body.category).trim().slice(0, 100);
      const description = textValue(body.description).trim().slice(0, 300);
      const cents = readCents(body.amount);
      const transactionDate = textValue(body.transactionDate);
      const clientId = body.clientId ? Number(body.clientId) : null;
      if (!['income', 'expense', 'investment'].includes(type) || !['realized', 'planned'].includes(status)
        || !category || !description || !cents || !isDateKey(transactionDate)) {
        return json({ error: 'Preencha tipo, situação, categoria, descrição, valor e data corretamente.' }, 400);
      }
      if (clientId && !await ownedClient(user.organizationId, clientId)) return json({ error: 'Cliente inválido para esta empresa.' }, 400);
      if (type !== 'income' && clientId) return json({ error: 'Somente receitas podem ser vinculadas a clientes.' }, 400);
      const values = {
        clientId, type, category, description, amount: cents / 100, transactionDate, status,
        settledDate: status === 'realized' ? transactionDate : null,
      };
      if (action === 'createTransaction') {
        const create = (executor: Database) => executor.transaction(async tx => {
          const [created] = await tx.insert(financialTransactions).values({
            organizationId: user.organizationId, createdBy: user.id, ...values,
            source: 'manual', createdAt: new Date().toISOString(),
          }).$returningId();
          const queuedPayment = isOperationalPayment({ ...values, source: 'manual' });
          if (queuedPayment) await queueOperationalPayment(tx, user.organizationId, created.id, new Date().toISOString());
          await writeAudit(user, 'create_financial_transaction', 'financial_transaction', created.id, `${status}: ${type}: ${description}`, tx, { notify: !queuedPayment });
        });
        if (clientId) await withClientBillingLock(user.organizationId, clientId, create);
        else await create(db);
      } else {
        if (!Number.isInteger(id)) return json({ error: 'Lançamento inválido.' }, 400);
        await changeTransaction(user, id, async (tx, existing) => {
          await tx.update(financialTransactions).set(values).where(transactionScope(user.organizationId, id));
          const queuedPayment = existing.status === 'planned' && isOperationalPayment({ ...values, source: existing.source });
          if (queuedPayment) {
            await queueOperationalPayment(tx, user.organizationId, id, new Date().toISOString());
          }
          await writeAudit(user, 'update_financial_transaction', 'financial_transaction', id, `${status}: ${type}: ${description}`, tx, { notify: !queuedPayment });
        });
      }
    } else if (action === 'settleTransaction') {
      const id = Number(body.id);
      const settledDate = textValue(body.settledDate) || saoPauloDateKey();
      if (!Number.isInteger(id) || !isDateKey(settledDate)) return json({ error: 'Lançamento ou data de baixa inválidos.' }, 400);
      await changeTransaction(user, id, async (tx, existing) => {
        if (existing.status !== 'planned') throw new SubscriptionError('Este lançamento já está realizado.', 409);
        if (existing.clientId && existing.type === 'income' && isSubscriptionCharge(existing)) {
          const { periods } = await loadClientBilling(tx, user.organizationId, existing.clientId, existing.transactionDate);
          if (currentCoverage(periods, existing.transactionDate)?.kind === 'paid') {
            throw new SubscriptionError('Esta mensalidade já tem cobertura paga. Revise a cobrança antes de registrar a baixa.', 409);
          }
        }
        await tx.update(financialTransactions).set({ status: 'realized', settledDate }).where(transactionScope(user.organizationId, id));
        const queuedPayment = isOperationalPayment({ ...existing, status: 'realized' });
        if (queuedPayment) await queueOperationalPayment(tx, user.organizationId, id, new Date().toISOString());
        await writeAudit(user, 'settle_financial_transaction', 'financial_transaction', id, `${settledDate}: ${existing.description}`, tx, { notify: !queuedPayment });
      });
    } else if (action === 'reconcileBalance') {
      await runFinanceAction(user, {
        action: 'adjustBalance', requestId: randomUUID(), amount: body.targetBalance,
        transactionDate: textValue(body.transactionDate) || saoPauloDateKey(), reason: 'Conciliação do caixa geral',
      });
    } else if (action === 'deleteTransaction') {
      const id = Number(body.id);
      if (!Number.isInteger(id)) return json({ error: 'Lançamento inválido.' }, 400);
      await changeTransaction(user, id, async (tx, existing) => {
        await tx.delete(financialTransactions).where(transactionScope(user.organizationId, id));
        await writeAudit(user, 'delete_financial_transaction', 'financial_transaction', id, existing.source, tx);
      });
    } else {
      return json({ error: 'Ação desconhecida.' }, 400);
    }
    dispatchOperationalNotifications(user.organizationId);
    return json({ ok: true });
  } catch (error) {
    if (error instanceof FinanceError) return json({ error: error.message }, error.status);
    return authErrorResponse(error) ?? subscriptionErrorResponse(error)
      ?? json({ error: error instanceof Error ? error.message : 'Falha ao salvar o lançamento.' }, 500);
  }
}
