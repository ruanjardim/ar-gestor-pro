import { addDaysToDateKey, addMonthsToDateKey, dateKeyDifference, isDateKey } from './business-date.ts';

export const financialTypes = {
  income: 'Receita', expense: 'Despesa', cost: 'Custo', investment: 'Investimento',
  contribution: 'Aporte', withdrawal: 'Retirada',
} as const;
export type FinancialType = keyof typeof financialTypes;
export type FinanceRegime = 'cash' | 'accrual';
export type ClassificationKind = 'category' | 'cost_center' | 'supplier';
export const financeSources = {
  obligation: 'finance_obligation', settlement: 'finance_settlement', movement: 'finance_movement',
  appLicense: 'finance_app_license',
  appLicenseSettlement: 'finance_license_settlement', appLicenseReversal: 'finance_license_reversal',
  reversal: 'finance_reversal', transferIn: 'finance_transfer_in', transferOut: 'finance_transfer_out',
  opening: 'finance_opening', adjustment: 'balance_adjustment',
  efiPix: 'efi_pix_payment', efiPixFee: 'efi_pix_fee', efiPixUnallocated: 'efi_pix_unallocated',
} as const;
export const appLicenseLedgerSources = [financeSources.appLicense, financeSources.appLicenseSettlement, financeSources.appLicenseReversal];

export const financeSections = {
  overview: 'Visão geral financeira', payable: 'Contas a pagar', receivable: 'Contas a receber',
  cash: 'Fluxo de caixa', movements: 'Movimentações financeiras', accounts: 'Contas bancárias e caixas',
  reconciliation: 'Conciliação financeira', suppliers: 'Fornecedores', categories: 'Categorias financeiras',
  centers: 'Centros de custo', dre: 'DRE Gerencial', reports: 'Relatórios financeiros',
} as const;
export type FinanceSection = keyof typeof financeSections;

export const suggestedCategories: Record<FinancialType, string[]> = {
  income: ['Vendas', 'Serviços', 'Outras receitas'],
  expense: ['Hospedagem', 'Software', 'Marketing', 'Impostos', 'Salários', 'Manutenção', 'Prestadores', 'Despesas administrativas'],
  cost: ['Insumos', 'Matérias-primas', 'Mercadorias', 'Fornecedores', 'Custos de serviços'],
  investment: ['Equipamentos', 'Capacitação', 'Desenvolvimento'],
  contribution: ['Aporte de sócios'],
  withdrawal: ['Retirada de sócios'],
};

export const generalAccount = { id: 0, name: 'Caixa geral', kind: 'cash' };
export const maxFinanceCents = 999_999_999_999;
export const maxReceiptBytes = 1_500_000;

export type FinanceAccount = { id: number; name: string; kind: string };
export type FinanceClassification = {
  id: number; kind: string; name: string; financialType: string; parentId: number; reference: string;
};
export type FinanceDetail = {
  operationId: number | null; accountId: number | null; categoryId: number | null;
  costCenterId: number | null; supplierId: number | null; issueDate: string | null; competenceDate: string | null;
  obligationId: number | null; reversesId: number | null; principalCents: number;
  interestCents: number; penaltyCents: number; discountCents: number; cancelledOn: string | null;
  reconciledOn: string | null; reconciliationReference: string | null;
};
export type FinanceEntry = {
  id: number; clientId: number | null; clientName: string | null; createdByName: string | null;
  type: string; category: string; description: string; amount: number; transactionDate: string; status: string;
  settledDate: string | null; source: string; createdAt: string; protected: boolean; covered: boolean;
  details: FinanceDetail | null;
};
export type SubscriptionDue = {
  id: string; clientId: number; clientName: string; description: string; dueDate: string; amount: number;
};
export type FinanceSnapshot = {
  today: string;
  organizationName: string;
  entries: FinanceEntry[];
  clients: Array<{ id: number; name: string; enrolledOn: string | null }>;
  subscriptionDues: SubscriptionDue[];
  accounts: FinanceAccount[];
  classifications: FinanceClassification[];
  receipts: Array<{ id: number; transactionId: number; name: string }>;
  history: Array<{ id: number; target: number | null; action: string; at: string; actor: string | null; detail: string | null }>;
  appLicenseCounts?: { paid: number; exempt: number };
};

export function readCents(value: unknown, signed = false) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const input = String(value).trim();
  if (!/^-?\d{1,10}(?:[.,]\d{1,2})?$/.test(input)) return null;
  const negative = input.startsWith('-');
  const [whole, fraction = ''] = input.replace(/^-/, '').split(/[.,]/);
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return cents <= maxFinanceCents && (!negative || signed) ? (negative ? -cents : cents) : null;
}

export const ledgerCents = (amount: number) => Math.sign(amount) * Math.round((Math.abs(amount) + Number.EPSILON) * 100);
export const cashDate = (entry: Pick<FinanceEntry, 'settledDate' | 'transactionDate'>) => entry.settledDate || entry.transactionDate;
export const accountOf = (entry: FinanceEntry) => entry.details?.accountId ?? generalAccount.id;
export const inWindow = (date: string, start: string, next: string) => start <= date && date < next;
export const isFinancialType = (value: string): value is FinancialType => Object.hasOwn(financialTypes, value);
const isDebit = (type: string) => ['expense', 'cost', 'investment', 'withdrawal'].includes(type);

export function buildSchedule(input: {
  cents: number; issueDate: string; competenceDate: string; dueDate: string;
  mode: 'single' | 'installments' | 'recurring'; count: number; interval: number;
}) {
  const count = input.mode === 'single' ? 1 : input.count;
  const share = input.mode === 'installments' ? Math.floor(input.cents / count) : input.cents;
  const remainder = input.mode === 'installments' ? input.cents % count : 0;
  return Array.from({ length: count }, (_, index) => {
    const dueOffset = input.interval * index;
    const issueOffset = input.mode === 'recurring' ? dueOffset : 0;
    return {
      cents: share + Number(index < remainder),
      issueDate: addMonthsToDateKey(input.issueDate, issueOffset),
      competenceDate: addMonthsToDateKey(input.competenceDate, issueOffset),
      dueDate: addMonthsToDateKey(input.dueDate, dueOffset),
    };
  });
}

export type FinanceTitle = {
  id: string; entry: FinanceEntry | null; clientId: number | null; counterparty: string | null;
  description: string; dueDate: string; cents: number; openCents: number;
  status: 'pending' | 'partial' | 'overdue' | 'settled' | 'cancelled'; overdue: boolean; subscription: boolean;
  receipt?: boolean;
};

export function isObligation(entry: FinanceEntry) {
  return entry.status === 'planned' || entry.source === financeSources.obligation || Boolean(entry.details?.cancelledOn);
}

export const allocationSign = (entry: Pick<FinanceEntry, 'source'>) =>
  entry.source === financeSources.reversal || entry.source === financeSources.appLicenseReversal ? -1 : 1;

export function settlementsByTitle(entries: FinanceEntry[]) {
  const groups = new Map<number, FinanceEntry[]>();
  for (const entry of entries) {
    const id = entry.details?.obligationId;
    if (entry.status !== 'realized' || !id) continue;
    const group = groups.get(id);
    if (group) group.push(entry);
    else groups.set(id, [entry]);
  }
  return groups;
}

export function paidPrincipal(entries: FinanceEntry[], asOf: string) {
  return entries.reduce((total, entry) => cashDate(entry) > asOf ? total
    : total + (entry.details?.principalCents ?? 0) * allocationSign(entry), 0);
}

export function openTitles(
  entries: FinanceEntry[], dues: SubscriptionDue[], today: string, suppliers: Map<number, string>,
): FinanceTitle[] {
  const allocations = settlementsByTitle(entries);
  const posted = entries.filter(isObligation).map((entry): FinanceTitle => {
    const cents = ledgerCents(entry.amount);
    const paid = paidPrincipal(allocations.get(entry.id) ?? [], today);
    const cancelled = entry.status === 'cancelled' || entry.covered;
    const openCents = cancelled ? 0 : Math.max(cents - paid, 0);
    const overdue = openCents > 0 && entry.transactionDate < today;
    return {
      id: String(entry.id), entry, clientId: entry.clientId,
      counterparty: entry.clientName ?? suppliers.get(entry.details?.supplierId ?? 0) ?? null,
      description: entry.description, dueDate: entry.transactionDate, cents, openCents, overdue,
      status: cancelled ? 'cancelled' : openCents === 0 ? 'settled' : paid > 0 ? 'partial' : overdue ? 'overdue' : 'pending',
      subscription: entry.protected,
    };
  });
  const subscription = dues.map((due): FinanceTitle => ({
    id: due.id, entry: null, clientId: due.clientId, counterparty: due.clientName, description: due.description,
    dueDate: due.dueDate, cents: ledgerCents(due.amount), openCents: ledgerCents(due.amount),
    status: due.dueDate < today ? 'overdue' : 'pending', overdue: due.dueDate < today, subscription: true,
  }));
  const reversedReceipts = new Set(entries.flatMap(entry => entry.details?.reversesId ? [entry.details.reversesId] : []));
  const receipts = entries.filter(entry => entry.type === 'income' && entry.status === 'realized' && entry.protected && entry.clientId
    && !entry.details?.reversesId && !reversedReceipts.has(entry.id))
    .map((entry): FinanceTitle => ({
      id: String(entry.id), entry, clientId: entry.clientId, counterparty: entry.clientName, description: entry.description,
      dueDate: cashDate(entry), cents: ledgerCents(entry.amount), openCents: 0, status: 'settled',
      overdue: false, subscription: true, receipt: true,
    }));
  return [...posted, ...subscription, ...receipts];
}

export const isReceivable = (title: FinanceTitle) => !title.entry || title.entry.type === 'income';

export type FinanceLine = {
  entry: FinanceEntry; date: string; cents: number; type: FinancialType | 'transfer' | 'adjustment'; cashDelta: number;
};

export function cashLines(entries: FinanceEntry[]): FinanceLine[] {
  const lines: FinanceLine[] = [];
  for (const entry of entries) {
    if (entry.status !== 'realized') continue;
    const cents = ledgerCents(entry.amount) * allocationSign(entry);
    const date = cashDate(entry);
    if (entry.source === financeSources.transferIn || entry.source === financeSources.transferOut) {
      lines.push({ entry, date, cents, type: 'transfer', cashDelta: entry.source === financeSources.transferIn ? cents : -cents });
    } else if (isFinancialType(entry.type)) {
      const type = entry.source === financeSources.adjustment ? 'adjustment' : entry.type;
      lines.push({ entry, date, cents, type, cashDelta: isDebit(entry.type) ? -cents : cents });
    }
  }
  return lines;
}

export function accrualLines(entries: FinanceEntry[], cash: FinanceLine[]): FinanceLine[] {
  const lines = cash.flatMap(line => {
    const { entry } = line;
    if (line.type === 'transfer' || line.type === 'adjustment' || entry.source === financeSources.opening) return [];
    if (entry.details?.obligationId) {
      const adjustment = (entry.details.interestCents + entry.details.penaltyCents - entry.details.discountCents) * allocationSign(entry);
      return adjustment ? [{ ...line, cents: adjustment }] : [];
    }
    return [{ ...line, date: entry.details?.competenceDate ?? line.date }];
  });
  for (const entry of entries) {
    if (!isObligation(entry) || entry.status === 'cancelled' || entry.covered || entry.protected || !isFinancialType(entry.type)) continue;
    lines.push({
      entry, type: entry.type, date: entry.details?.competenceDate ?? entry.transactionDate,
      cents: ledgerCents(entry.amount), cashDelta: 0,
    });
  }
  return lines;
}

export function financialResult(lines: FinanceLine[]) {
  const totals = { income: 0, cost: 0, expense: 0, investment: 0 };
  for (const line of lines) {
    if (line.type in totals) totals[line.type as keyof typeof totals] += line.cents;
  }
  const gross = totals.income - totals.cost;
  const result = gross - totals.expense;
  return { ...totals, gross, result, margin: totals.income > 0 ? result / totals.income : null };
}

export function historicalOverdue(entries: FinanceEntry[], monthEnd: string, allocations: Map<number, FinanceEntry[]>) {
  return entries.reduce((total, entry) => {
    if (entry.type !== 'income' || entry.protected || !isObligation(entry) || entry.transactionDate >= monthEnd
      || !entry.details?.issueDate || entry.details.issueDate > monthEnd) return total;
    const cancelledOn = entry.details.cancelledOn;
    if (entry.status === 'cancelled' && (!cancelledOn || cancelledOn <= monthEnd)) return total;
    return total + Math.max(0, ledgerCents(entry.amount) - paidPrincipal(allocations.get(entry.id) ?? [], monthEnd));
  }, 0);
}

export function agingBuckets(titles: FinanceTitle[], today: string) {
  const limits = [0, 30, 60, 90, Infinity];
  const result = ['A vencer', '1–30 dias', '31–60 dias', '61–90 dias', 'Mais de 90 dias']
    .map(name => ({ name, cents: 0 }));
  for (const title of titles) {
    if (!isReceivable(title) || title.openCents <= 0) continue;
    const age = dateKeyDifference(today, title.dueDate);
    const bucket = limits.findIndex(limit => age <= limit);
    if (bucket >= 0) result[bucket].cents += title.openCents;
  }
  return result;
}

export function periodMonths(start: string, next: string) {
  const months: Array<{ start: string; next: string; end: string }> = [];
  if (!isDateKey(start) || !isDateKey(next)) return months;
  for (let month = start.slice(0, 7) + '-01'; month < next && months.length < 36;) {
    const nextMonth = addMonthsToDateKey(month, 1);
    const end = nextMonth < next ? nextMonth : next;
    months.push({ start: month < start ? start : month, next: end, end: addDaysToDateKey(end, -1) });
    month = nextMonth;
  }
  return months;
}
