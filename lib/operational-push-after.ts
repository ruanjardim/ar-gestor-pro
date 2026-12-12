import { after } from 'next/server';
import { runOperationalPushJob } from '@/lib/operational-push';

export function dispatchOperationalNotifications(organizationId: number) {
  after(async () => {
    try { await runOperationalPushJob({ organizationId }); }
    catch { console.warn('[operational-push] As notificações serão retomadas no próximo agendamento.'); }
  });
}
