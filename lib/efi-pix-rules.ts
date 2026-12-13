import { addDaysToDateKey, saoPauloDateKey } from './business-date.ts';

export const efiPixHosts = {
  sandbox: 'pix-h.api.efipay.com.br',
  production: 'pix.api.efipay.com.br',
} as const;
export type EfiEnvironment = keyof typeof efiPixHosts;
export const efiScopes = ['cob.write', 'cob.read', 'pix.read', 'payloadlocation.read'] as const;
export const efiTxid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
export const efiEndToEndId = (value: unknown): value is string => typeof value === 'string' && /^E\d{8}[A-Za-z0-9]{23}$/.test(value);
export const efiRandomKey = (value: string) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export const efiObject = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
export const efiMoneyCents = (value: unknown): number | null => typeof value === 'string' && /^(?:0|[1-9]\d{0,8})\.\d{2}$/.test(value)
  ? Number(value.replace('.', '')) : null;

export const efiChargeLabels = {
  creating: 'Em emissão', active: 'Pendente', overdue: 'Vencida', canceling: 'Cancelamento em andamento',
  expired: 'QR Code expirado', canceled: 'Cancelada', completed: 'Paga', review: 'Em revisão', failed: 'Falha na emissão',
} as const;
export type EfiChargeStatus = keyof typeof efiChargeLabels;

export function efiQrImage(value: unknown) {
  return typeof value === 'string' && value.length <= 60_000
    && /^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : null;
}

export function efiCopyCode(value: unknown) {
  return typeof value === 'string' && value.length <= 1024 && /^000201[\x20-\x7e]+$/.test(value) ? value : null;
}

export function efiChargeExpiration(dueDate: string, now: Date) {
  const graceEnd = Date.parse(addDaysToDateKey(dueDate, 6) + 'T00:00:00-03:00');
  return new Date(Math.max(now.getTime() + 86_400_000, graceEnd)).toISOString();
}

export function efiChargeStatus(state: string, dueDate: string, expiresAt: string, now = new Date()): EfiChargeStatus {
  if (state !== 'active') return Object.hasOwn(efiChargeLabels, state) ? state as EfiChargeStatus : 'review';
  if (Date.parse(expiresAt) <= now.getTime()) return 'expired';
  return dueDate < saoPauloDateKey(now) ? 'overdue' : 'active';
}

export function parseEfiPayment(raw: unknown) {
  const row = efiObject(raw);
  const grossCents = efiMoneyCents(row.valor);
  const fee = efiMoneyCents(efiObject(row.gnExtras).tarifa);
  const paidAt = typeof row.horario === 'string' && /T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(row.horario)
    ? Date.parse(row.horario) : NaN;
  if (!efiTxid(row.txid) || !efiEndToEndId(row.endToEndId) || grossCents === null || grossCents <= 0 || !Number.isFinite(paidAt)) return null;
  return {
    txid: row.txid, e2eId: row.endToEndId, grossCents, paidAt: new Date(paidAt).toISOString(),
    feeCents: fee !== null && fee <= grossCents ? fee : null,
    key: typeof row.chave === 'string' ? row.chave : null,
    hasRefund: Array.isArray(row.devolucoes) && row.devolucoes.some(item => efiObject(item).status !== 'NAO_REALIZADO'),
  };
}

export type VerifiedEfiPayment = NonNullable<ReturnType<typeof parseEfiPayment>>;
