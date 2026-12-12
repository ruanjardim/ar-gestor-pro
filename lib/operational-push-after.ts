import { after } from 'next/server';
import { runOperationalPushJob } from '@/lib/operational-push';

export function dispatchPaymentNotification(organizationId: number) {
  after(async () => {
    try { await runOperationalPushJob({ organizationId }); }
    catch { console.warn('[operational-push] A confirmação será retomada no próximo agendamento.'); }
  });
}
