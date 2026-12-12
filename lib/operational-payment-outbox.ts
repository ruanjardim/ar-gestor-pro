import type { Database } from '@/db';
import { operationalPaymentOutbox } from '@/db/schema';
import { financeSources } from '@/lib/enterprise-finance';

export function isOperationalPayment(row: { type: string; amount: number; status?: string; source?: string }) {
  return ['income', 'expense', 'cost', 'investment'].includes(row.type) && row.amount > 0 && row.status === 'realized'
    && ![financeSources.adjustment, financeSources.opening, financeSources.reversal, financeSources.appLicenseReversal].some(source => source === row.source);
}

export async function queueOperationalPayment(db: Pick<Database, 'insert'>, organizationId: number, transactionId: number, queuedAt: string) {
  await db.insert(operationalPaymentOutbox).values({ transactionId, organizationId, queuedAt })
    .onDuplicateKeyUpdate({ set: { transactionId } });
}
