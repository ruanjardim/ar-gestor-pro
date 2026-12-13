import { and, count, desc, eq, getTableColumns, gt, gte, inArray, lt, lte, or } from 'drizzle-orm';
import { getDb } from '@/db';
import { efiPixCharges as charges, efiPixPayments as payments, organizations } from '@/db/schema';
import { saoPauloDateKey } from '@/lib/business-date';
import { efiPixConfig, pixSignature, validPixSignature, type EfiPixConfig } from '@/lib/efi-pix-bank';
import { getPixAccount, type EfiCharge } from '@/lib/efi-pix-ledger';
import { efiChargeStatus, efiTxid } from '@/lib/efi-pix-rules';
import { currentPixCycle, findPixCharge, pixChargeScope, requirePixSchema } from '@/lib/efi-pix-service';

const pageSize = 20;
const payPath = '/pagar/pix/';
const linkMac = (config: EfiPixConfig, txid: string) => pixSignature(config.linkSecret,
  [config.environment, config.organizationId, txid].join(':'));
const sendable = (status: string) => status === 'active' || status === 'overdue';

export function projectPixCharge(row: Omit<EfiCharge, 'pixCode' | 'qrImage'>) {
  return {
    id: row.id, clientId: row.clientId, clientName: row.clientName, dueDate: row.dueDate,
    cents: row.expectedCents, createdAt: row.createdAt, status: efiChargeStatus(row.state, row.dueDate, row.expiresAt),
    expiresAt: row.expiresAt, txid: row.txid, lastCheckedAt: row.lastCheckedAt, result: row.result,
  };
}

const paymentColumns = {
  id: payments.id, chargeId: payments.chargeId, reference: payments.e2eId, paidAt: payments.paidAt, state: payments.state,
  grossCents: payments.grossCents, feeCents: payments.feeCents, feeSource: payments.feeSource,
  receiptId: payments.receiptId, feeId: payments.feeId, reason: payments.reason, recordedAt: payments.recordedAt,
  clientName: charges.clientName, dueDate: charges.dueDate, txid: charges.txid,
};
type ProjectPayment = { grossCents: number; feeCents: number | null; feeSource: string | null };
const withNet = <T extends ProjectPayment>(row: T) => ({
  ...row, netCents: row.feeSource && row.feeCents !== null ? row.grossCents - row.feeCents : null,
});

export async function pixDetail(config: EfiPixConfig, id: number) {
  await requirePixSchema();
  const db = getDb();
  const charge = await findPixCharge(db, config, id);
  const data = projectPixCharge(charge);
  const [history, cycle] = await Promise.all([
    db.select(paymentColumns).from(payments).innerJoin(charges, and(eq(charges.id, payments.chargeId), pixChargeScope(config)))
      .where(and(eq(payments.organizationId, config.organizationId), eq(payments.environment, config.environment), eq(payments.chargeId, id)))
      .orderBy(desc(payments.id)).limit(80),
    sendable(data.status) ? currentPixCycle(db, config.organizationId, charge.clientId) : null,
  ]);
  const payable = cycle?.payable && cycle.client.dueDate === charge.dueDate
    && cycle.revision === charge.billingRevision && cycle.cents === charge.expectedCents && !history.length;
  return { ...data, status: sendable(data.status) && !payable ? 'review' as const : data.status,
    code: payable ? charge.pixCode : null, image: payable ? charge.qrImage : null,
    paymentPath: payable && charge.pixCode && charge.qrImage ? payPath + charge.txid + '.' + linkMac(config, charge.txid) : null,
    payments: history.map(withNet),
  };
}

export async function pixSummary(config: EfiPixConfig, requestedPage: number, view: string, scopeClient?: number) {
  await requirePixSchema();
  const db = getDb();
  const scoped = and(pixChargeScope(config), scopeClient ? eq(charges.clientId, scopeClient) : undefined);
  const now = new Date().toISOString();
  const today = saoPauloDateKey();
  const condition = view === 'active' ? and(inArray(charges.state, ['active', 'creating', 'canceling']), gt(charges.expiresAt, now), gte(charges.dueDate, today))
    : view === 'overdue' ? and(eq(charges.state, 'active'), gt(charges.expiresAt, now), lt(charges.dueDate, today))
      : view === 'expired' ? or(eq(charges.state, 'expired'), and(eq(charges.state, 'active'), lte(charges.expiresAt, now)))
        : ['completed', 'canceled', 'review', 'failed'].includes(view) ? eq(charges.state, view) : undefined;
  const criteria = and(scoped, condition);
  const paymentCriteria = and(scoped, eq(payments.organizationId, config.organizationId), eq(payments.environment, config.environment));
  const [totals, account] = await Promise.all([
    view === 'payments'
      ? db.select({ total: count() }).from(payments).innerJoin(charges, eq(charges.id, payments.chargeId)).where(paymentCriteria)
      : db.select({ total: count() }).from(charges).where(criteria),
    getPixAccount(db, config.organizationId, config.accountId),
  ]);
  const pages = Math.max(1, Math.ceil(totals[0].total / pageSize));
  const page = Math.min(requestedPage, pages);
  const offset = (page - 1) * pageSize;
  const { pixCode: _code, qrImage: _image, ...columns } = getTableColumns(charges);
  const [chargeRows, payRows] = await Promise.all([
    view === 'payments' ? [] : db.select(columns).from(charges).where(criteria).orderBy(desc(charges.id)).limit(pageSize).offset(offset),
    view === 'payments' ? db.select(paymentColumns).from(payments).innerJoin(charges, eq(charges.id, payments.chargeId))
      .where(paymentCriteria).orderBy(desc(payments.id)).limit(pageSize).offset(offset) : [],
  ]);
  return {
    enabled: true as const, environment: config.environment, poll: true, relayConfigured: Boolean(config.webhookSecret),
    account, page, pages, charges: chargeRows.map(projectPixCharge), payments: payRows.map(row => withNet(row)),
  };
}

export async function publicEfiCharge(code: string) {
  if (!/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(code)) return null;
  try {
    const config = efiPixConfig();
    const [txid, signature] = code.split('.');
    if (!config || !efiTxid(txid) || !validPixSignature(linkMac(config, txid), signature)) return null;
    await requirePixSchema();
    const db = getDb();
    const [company] = await db.select({ id: organizations.id }).from(organizations)
      .where(and(eq(organizations.id, config.organizationId), eq(organizations.status, 'active'))).limit(1);
    if (!company) return null;
    const detail = await pixDetail(config, (await findPixCharge(db, config, txid)).id);
    return { dueDate: detail.dueDate, cents: detail.cents, status: detail.status, expiry: detail.expiresAt,
      code: detail.code, image: detail.image, environment: config.environment };
  } catch { return null; }
}
