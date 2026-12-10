import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema, getDb, withClientBillingLock, type Database } from '@/db';
import { clients, financialTransactions, subscriptionEvents, users } from '@/db/schema';
import { authErrorResponse, ensureSameOrigin, requireFinanceAccess, writeAudit, type SessionUser } from '@/lib/auth';
import { addDaysToDateKey, addMonthsToDateKey, saoPauloDateKey } from '@/lib/business-date';
import { chargeAllowed, currentCoverage, cycleCharge, isSubscriptionCharge } from '@/lib/subscription-billing';
import { cancelledChargeAction, loadClientBilling, loadOrganizationBilling, subscriptionErrorResponse } from '@/lib/subscription-service';
import { SubscriptionError } from '@/lib/subscription-planning';
import { financeComparisonWindows, type FinanceComparison, type FinanceScope } from '@/lib/finance-comparison';

export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) => Response.json(data, { status });
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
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
    const period = requestedPeriod && datePattern.test(requestedPeriod) ? requestedPeriod : today;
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

function sumByType(rows: Array<{ type: string; amount: number }>) {
  return rows.reduce((totals, row) => {
    if (row.type === 'income' || row.type === 'expense' || row.type === 'investment') totals[row.type] += row.amount;
    return totals;
  }, { income: 0, expense: 0, investment: 0 });
}

async function ownedClient(organizationId: number, clientId: number | null) {
  if (!clientId) return null;
  const [client] = await getDb().select({ id: clients.id, name: clients.name, amount: clients.amount })
    .from(clients)
    .where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId)))
    .limit(1);
  return client ?? null;
}

type FinanceTx = Parameters<Parameters<Database['transaction']>[0]>[0];
const transactionScope = (organizationId: number, id: number) => and(
  eq(financialTransactions.id, id), eq(financialTransactions.organizationId, organizationId),
);

async function changeTransaction(user: SessionUser, id: number, action: (tx: FinanceTx, entry: typeof financialTransactions.$inferSelect) => Promise<void>) {
  const ready = await ensureSubscriptionBillingSchema();
  if (!ready) throw new SubscriptionError('Não foi possível verificar vínculos de assinatura. Tente novamente.', 503);
  const db = getDb();
  const scope = transactionScope(user.organizationId, id);
  const [reference] = await db.select({ clientId: financialTransactions.clientId }).from(financialTransactions).where(scope).limit(1);
  if (!reference) throw new SubscriptionError('Lançamento não encontrado.', 404);
  const change = (executor: Database) => executor.transaction(async tx => {
    const [existing] = await tx.select().from(financialTransactions).where(scope).limit(1).for('update');
    if (!existing) throw new SubscriptionError('Lançamento não encontrado.', 404);
    if (existing.clientId !== reference.clientId) throw new SubscriptionError('O vínculo do lançamento mudou. Atualize o Financeiro.', 409);
    const [link] = await tx.select({ id: subscriptionEvents.id }).from(subscriptionEvents).where(and(
      eq(subscriptionEvents.organizationId, user.organizationId), eq(subscriptionEvents.financialTransactionId, id),
    )).limit(1);
    if (link || existing.status === 'cancelled') {
      throw new SubscriptionError('Este lançamento faz parte do histórico de uma assinatura e está protegido.', 409);
    }
    await action(tx, existing);
  });
  if (reference.clientId) await withClientBillingLock(user.organizationId, reference.clientId, change);
  else await change(db);
}

export async function GET(request: Request) {
  try {
    const user = await requireFinanceAccess(request);
    if (!await ensureFinancialPlanningSchema()) return json({ error: 'Não foi possível preparar o planejamento financeiro.' }, 503);
    const bounds = periodBounds(new URL(request.url).searchParams);
    const today = saoPauloDateKey();
    const db = getDb();
    const subscriptionsReady = await ensureSubscriptionBillingSchema();
    const [rawTransactions, clientRows, receiptLinks] = await Promise.all([
      db.select({
        id: financialTransactions.id,
        clientId: financialTransactions.clientId,
        clientName: clients.name,
        createdByName: users.name,
        type: financialTransactions.type,
        category: financialTransactions.category,
        description: financialTransactions.description,
        amount: financialTransactions.amount,
        transactionDate: financialTransactions.transactionDate,
        status: financialTransactions.status,
        settledDate: financialTransactions.settledDate,
        source: financialTransactions.source,
        createdAt: financialTransactions.createdAt,
      }).from(financialTransactions)
        .leftJoin(clients, and(eq(financialTransactions.clientId, clients.id), eq(clients.organizationId, user.organizationId)))
        .leftJoin(users, eq(financialTransactions.createdBy, users.id))
        .where(eq(financialTransactions.organizationId, user.organizationId))
        .orderBy(desc(financialTransactions.transactionDate), desc(financialTransactions.id)),
      db.select({
        id: clients.id,
        name: clients.name,
        amount: clients.amount,
        dueDate: clients.dueDate,
        billingStatus: clients.billingStatus,
        billingEndsAt: clients.billingEndsAt,
      }).from(clients).where(eq(clients.organizationId, user.organizationId)).orderBy(clients.name),
      subscriptionsReady ? db.select({ id: subscriptionEvents.financialTransactionId, action: subscriptionEvents.action }).from(subscriptionEvents)
        .where(and(eq(subscriptionEvents.organizationId, user.organizationId), isNotNull(subscriptionEvents.financialTransactionId))) : [],
    ]);

    const lockedReceipts = new Set(receiptLinks.map(link => link.id));
    const cancelled = new Set(receiptLinks.filter(link => link.action === cancelledChargeAction).map(link => link.id));
    const transactionRows = rawTransactions.map(row => ({ ...row, status: cancelled.has(row.id) ? 'cancelled' : row.status }));
    const plannedSubscriptions = transactionRows.filter(row =>
      row.status === 'planned' && row.type === 'income' && row.clientId !== null && isSubscriptionCharge(row));
    const coverageFrom = plannedSubscriptions.reduce((date, row) => row.transactionDate < date ? row.transactionDate : date, today);
    const billing = subscriptionsReady ? await loadOrganizationBilling(user.organizationId, coverageFrom) : null;
    const coveredCharges = new Set(plannedSubscriptions.filter(row => row.clientId !== null
      && currentCoverage(billing?.periods.get(row.clientId) ?? [], row.transactionDate)?.kind === 'paid').map(row => row.id));
    const transactions = transactionRows.filter((row) => {
      const effectiveDate = row.status === 'realized' ? (row.settledDate || row.transactionDate) : row.transactionDate;
      return isInPeriod(effectiveDate, bounds.start, bounds.next);
    }).map(row => ({ ...row, immutable: row.status === 'cancelled' || lockedReceipts.has(row.id) }));
    const realizedAll = transactionRows.filter((row) => row.status === 'realized');
    const realizedPeriod = transactions.filter((row) => row.status === 'realized');
    const plannedPeriod = transactions.filter((row) => row.status === 'planned' && !coveredCharges.has(row.id));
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
    const plannedIncome = transactionRows.filter(row => row.status === 'planned' && row.type === 'income' && !coveredCharges.has(row.id));
    const plannedClientDueKeys = new Set(plannedIncome.filter(row => row.clientId).map(row => `${row.clientId}:${row.transactionDate}`));
    const clientReceivables = clientRows
      .filter((client) => client.amount > 0
        && chargeAllowed(client, billing?.periods.get(client.id) ?? [], today)
        && !plannedClientDueKeys.has(`${client.id}:${client.dueDate}`))
      .map((client) => ({
        id: `client-${client.id}-${client.dueDate}`,
        source: 'client_due',
        clientId: client.id,
        clientName: client.name,
        description: `Assinatura de ${client.name}`,
        dueDate: client.dueDate,
        amount: cycleCharge(client.amount, billing?.settings.get(client.id)),
        overdue: client.dueDate < today,
      }));
    const plannedReceivables = plannedIncome
      .map((row) => ({
        id: `transaction-${row.id}`,
        transactionId: row.id,
        source: 'planned_transaction',
        clientId: row.clientId,
        clientName: row.clientName,
        description: row.description,
        dueDate: row.transactionDate,
        amount: row.amount,
        overdue: row.transactionDate < today,
      }));
    const payables = transactionRows
      .filter((row) => row.status === 'planned' && (row.type === 'expense' || row.type === 'investment'))
      .map((row) => ({
        id: `transaction-${row.id}`,
        transactionId: row.id,
        source: 'planned_transaction',
        type: row.type,
        description: row.description,
        dueDate: row.transactionDate,
        amount: row.amount,
        overdue: row.transactionDate < today,
      }));
    const receivables = [...clientReceivables, ...plannedReceivables];
    const inScopeOrOverdue = <T extends { dueDate: string; overdue: boolean }>(row: T) => row.overdue || isInPeriod(row.dueDate, bounds.start, bounds.next);
    const scopedReceivables = receivables.filter(inScopeOrOverdue);
    const scopedPayables = payables.filter(inScopeOrOverdue);
    const currentBalance = ledgerTotals.income - ledgerTotals.expense - ledgerTotals.investment;
    const receivable = receivables.reduce((total, row) => total + row.amount, 0);
    const payable = payables.reduce((total, row) => total + row.amount, 0);

    return json({
      ...bounds,
      transactions,
      clients: clientRows.map(({ billingStatus: _billingStatus, billingEndsAt: _billingEndsAt, ...client }) => client),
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
        overdueReceivable: receivables.filter((row) => row.overdue).reduce((total, row) => total + row.amount, 0),
        overduePayable: payables.filter((row) => row.overdue).reduce((total, row) => total + row.amount, 0),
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
    if (!await ensureFinancialPlanningSchema()) return json({ error: 'Não foi possível preparar o planejamento financeiro.' }, 503);
    const body = await request.json() as Record<string, unknown>;
    const action = textValue(body.action);
    const db = getDb();

    if (action === 'createTransaction' || action === 'updateTransaction') {
      const id = Number(body.id);
      const type = textValue(body.type) as TransactionType;
      const status = (textValue(body.status) || 'realized') as TransactionStatus;
      const category = textValue(body.category).trim().slice(0, 100);
      const description = textValue(body.description).trim().slice(0, 300);
      const amount = Number(body.amount);
      const transactionDate = textValue(body.transactionDate);
      const clientId = body.clientId ? Number(body.clientId) : null;
      if (!['income', 'expense', 'investment'].includes(type) || !['realized', 'planned'].includes(status)
        || !category || !description || !Number.isFinite(amount) || amount <= 0 || !datePattern.test(transactionDate)) {
        return json({ error: 'Preencha tipo, situação, categoria, descrição, valor e data corretamente.' }, 400);
      }
      if (clientId && !await ownedClient(user.organizationId, clientId)) return json({ error: 'Cliente inválido para esta empresa.' }, 400);
      if (type !== 'income' && clientId) return json({ error: 'Somente receitas podem ser vinculadas a clientes.' }, 400);
      const values = {
        clientId, type, category, description, amount, transactionDate, status,
        settledDate: status === 'realized' ? transactionDate : null,
      };
      if (action === 'createTransaction') {
        const create = (executor: Database) => executor.transaction(async tx => {
          const [created] = await tx.insert(financialTransactions).values({
            organizationId: user.organizationId, createdBy: user.id, ...values,
            source: 'manual', createdAt: new Date().toISOString(),
          }).$returningId();
          await writeAudit(user, 'create_financial_transaction', 'financial_transaction', created.id, `${status}: ${type}: ${description}`, tx);
        });
        if (clientId) await withClientBillingLock(user.organizationId, clientId, create);
        else await create(db);
      } else {
        if (!Number.isInteger(id)) return json({ error: 'Lançamento inválido.' }, 400);
        await changeTransaction(user, id, async tx => {
          await tx.update(financialTransactions).set(values).where(transactionScope(user.organizationId, id));
          await writeAudit(user, 'update_financial_transaction', 'financial_transaction', id, `${status}: ${type}: ${description}`, tx);
        });
      }
    } else if (action === 'settleTransaction') {
      const id = Number(body.id);
      const settledDate = textValue(body.settledDate) || saoPauloDateKey();
      if (!Number.isInteger(id) || !datePattern.test(settledDate)) return json({ error: 'Lançamento ou data de baixa inválidos.' }, 400);
      await changeTransaction(user, id, async (tx, existing) => {
        if (existing.status !== 'planned') throw new SubscriptionError('Este lançamento já está realizado.', 409);
        if (existing.clientId && existing.type === 'income' && isSubscriptionCharge(existing)) {
          const { periods } = await loadClientBilling(tx, user.organizationId, existing.clientId, existing.transactionDate);
          if (currentCoverage(periods, existing.transactionDate)?.kind === 'paid') {
            throw new SubscriptionError('Esta mensalidade já tem cobertura paga. Revise a cobrança antes de registrar a baixa.', 409);
          }
        }
        await tx.update(financialTransactions).set({ status: 'realized', settledDate }).where(transactionScope(user.organizationId, id));
        await writeAudit(user, 'settle_financial_transaction', 'financial_transaction', id, `${settledDate}: ${existing.description}`, tx);
      });
    } else if (action === 'reconcileBalance') {
      const targetBalance = Number(body.targetBalance);
      const transactionDate = textValue(body.transactionDate) || saoPauloDateKey();
      if (!Number.isFinite(targetBalance) || !datePattern.test(transactionDate)) return json({ error: 'Informe o saldo real da conta e a data da conciliação.' }, 400);
      const rows = await db.select({ type: financialTransactions.type, amount: financialTransactions.amount })
        .from(financialTransactions)
        .where(and(eq(financialTransactions.organizationId, user.organizationId), eq(financialTransactions.status, 'realized')));
      const totals = sumByType(rows);
      const currentBalance = totals.income - totals.expense - totals.investment;
      const difference = Math.round((targetBalance - currentBalance) * 100) / 100;
      if (Math.abs(difference) >= 0.01) {
        const type: TransactionType = difference > 0 ? 'income' : 'expense';
        const [created] = await db.insert(financialTransactions).values({
          organizationId: user.organizationId,
          createdBy: user.id,
          type,
          category: 'Conciliação de saldo',
          description: `Ajuste de conciliação para saldo real de ${targetBalance.toFixed(2)}`,
          amount: Math.abs(difference),
          transactionDate,
          status: 'realized',
          settledDate: transactionDate,
          source: 'balance_adjustment',
          createdAt: new Date().toISOString(),
        }).$returningId();
        await writeAudit(user, 'reconcile_financial_balance', 'financial_transaction', created.id, `saldo ${currentBalance.toFixed(2)} → ${targetBalance.toFixed(2)}`);
      }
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
    return json({ ok: true });
  } catch (error) {
    return authErrorResponse(error) ?? subscriptionErrorResponse(error)
      ?? json({ error: error instanceof Error ? error.message : 'Falha ao salvar o lançamento.' }, 500);
  }
}
