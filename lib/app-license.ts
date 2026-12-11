import { addMonthsToDateKey, isDateKey } from './business-date.ts';
import { financeSources, readCents, type FinanceLine, type FinanceSnapshot, type FinanceTitle } from './enterprise-finance.ts';
import { paymentMethods, type PaymentMethod } from './subscription-billing.ts';

export const appRevenueCategory = 'Receita de Aplicativos e Licenças';
export const appInvestmentCategory = 'Investimento em Aplicativos e Licenças';
export const appCostCategory = 'Custos de Aplicativos e Licenças';
export const appLicenseAlertDays = 7;
export const appLicenseStatuses = { pending: 'A receber', paid: 'Recebido', exempt: 'Isento', cancelled: 'Cancelado' } as const;

export type AppLicense = {
  id: number; deviceId: number; app: string; activatedOn: string; expiresOn: string; dueOn: string | null;
  status: keyof typeof appLicenseStatuses; amountCents: number; openCents: number; hasPayments: boolean;
  paymentMethod: string; paidOn: string | null; accountId: number | null; titleId: number | null;
};

export type AppLicenseDraft = {
  requestId: string; action: 'configure' | 'renew' | 'revise' | 'receive'; expectedId: number | null;
  mode: 'paid' | 'exempt'; status: 'pending' | 'paid';
  amount: string; activatedOn: string; expiresOn: string; dueOn: string;
  paidOn: string; paymentMethod: string; accountId: string;
};

export type AppLicenseAlert = {
  id: number; clientId: number; clientName: string; app: string; device: string; expiresOn: string; expired: boolean;
  activatedOn: string; createdAt: string;
};

export function licenseEnd(activation: string) {
  return isDateKey(activation) ? addMonthsToDateKey(activation, 12) : '';
}

export function licensePaymentMethod(value: unknown): PaymentMethod | '' {
  return typeof value === 'string' && Object.hasOwn(paymentMethods, value) ? value as PaymentMethod : '';
}

export function parseAppLicenseDraft(raw: unknown, today: string) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('A configuração da licença do aplicativo é inválida.');
  const body = raw as Record<string, unknown>;
  const { action, requestId, expectedId, mode } = body;
  if (typeof requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)
    || (action !== 'configure' && action !== 'renew' && action !== 'revise' && action !== 'receive')
    || (mode !== 'paid' && mode !== 'exempt')
    || (expectedId != null && (typeof expectedId !== 'number' || !Number.isInteger(expectedId) || expectedId < 1))) {
    throw new Error('Configuração inválida. Reabra o dispositivo e tente de novo.');
  }
  const date = (value: unknown, label: string) => {
    if (typeof value !== 'string' || !isDateKey(value) || value < '1900-01-01' || value > '2199-12-31') {
      throw new Error('Informe uma data válida para ' + label + '.');
    }
    return value;
  };
  const activatedOn = date(body.activatedOn, 'a ativação');
  const expiresOn = date(body.expiresOn || licenseEnd(activatedOn), 'o vencimento da licença');
  if (expiresOn <= activatedOn) throw new Error('O vencimento da licença deve ser posterior à ativação.');
  const base = { action, requestId: requestId.toLowerCase(), expectedId: expectedId ?? null, mode, activatedOn, expiresOn };
  if (mode === 'exempt') {
    if (action === 'receive') throw new Error('Uma licença isenta não tem recebimento.');
    return { ...base, amountCents: 0, dueOn: null, paidOn: null, method: '', accountId: null };
  }
  const amountCents = readCents(body.amount);
  if (!amountCents) throw new Error('Informe um valor anual positivo, com até duas casas decimais.');
  if (body.status !== 'pending' && body.status !== 'paid') throw new Error('Selecione a situação financeira do aplicativo.');
  const paid = body.status === 'paid';
  if (action === 'receive' && !paid) throw new Error('Confirme o recebimento da licença.');
  const method = licensePaymentMethod(body.paymentMethod);
  if ((body.paymentMethod || paid) && !method) throw new Error('Selecione a forma de pagamento do aplicativo.');
  const paidOn = paid ? date(body.paidOn, 'o pagamento') : null;
  const accountId = typeof body.accountId === 'string' ? body.accountId
    : typeof body.accountId === 'number' ? String(body.accountId) : '';
  if (paidOn && (paidOn > today || !/^\d{1,10}$/.test(accountId))) throw new Error('Informe a conta de destino e uma data de pagamento até hoje.');
  return { ...base, amountCents, dueOn: date(body.dueOn || activatedOn, 'a cobrança'), paidOn, method, accountId: paidOn ? accountId : null };
}

export const sameLicenseApp = (left: string, right: string) => left.localeCompare(right, 'pt-BR', { sensitivity: 'base' }) === 0;

export function appRecovery(snapshot: FinanceSnapshot, cash: FinanceLine[], titles: FinanceTitle[], names: Map<number, string>) {
  const invoices = new Set(snapshot.entries.filter(row => row.source === financeSources.appLicense).map(row => row.id));
  const category = (entry: FinanceLine['entry'], expected: string) =>
    sameLicenseApp(names.get(entry.details?.categoryId ?? 0) ?? entry.category, expected);
  const appReceipt = (line: FinanceLine) => line.type === 'income'
    && (invoices.has(line.entry.details?.obligationId ?? 0) || category(line.entry, appRevenueCategory));
  const outgoing = cash.filter(line => line.date <= snapshot.today && ['expense', 'cost', 'investment'].includes(line.type));
  const received = cash.filter(line => line.date <= snapshot.today && appReceipt(line)).reduce((sum, line) => sum + line.cents, 0);
  const pending = titles.filter(title => title.openCents > 0 && title.entry?.type === 'income'
    && (invoices.has(title.entry.id) || category(title.entry, appRevenueCategory))).reduce((sum, title) => sum + title.openCents, 0);
  const investment = outgoing.filter(line => category(line.entry, appInvestmentCategory)).reduce((sum, line) => sum + line.cents, 0);
  const costs = outgoing.filter(line => category(line.entry, appCostCategory)).reduce((sum, line) => sum + line.cents, 0);
  const available = received - costs;
  const recovered = Math.max(0, Math.min(available, investment));
  const reversed = new Set(snapshot.entries.flatMap(row => row.details?.reversesId ? [row.details.reversesId] : []));
  const linkable = outgoing.filter(line => line.cents > 0 && !reversed.has(line.entry.id) && !line.entry.details?.reversesId
    && !category(line.entry, appInvestmentCategory) && !category(line.entry, appCostCategory)).map(line => line.entry);
  return {
    investment, costs, received, pending, recovered, remaining: Math.max(investment - recovered, 0),
    percent: investment > 0 ? recovered / investment : null, result: available - investment, linkable,
  };
}
