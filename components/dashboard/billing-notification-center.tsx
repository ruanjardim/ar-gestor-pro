'use client';

import { Bell, CheckCheck, Clock3, MessageCircle, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { billingAlertText, billingAlertTypes, defaultBillingPreferences, type BillingInbox, type BillingPreferences } from '@/lib/billing-alerts';
import { appLicenseAlertDays, type AppLicenseAlert } from '@/lib/app-license';
import { dateLabel } from '@/components/finance/finance-ui';

type Inbox = BillingInbox & { appLicenses?: AppLicenseAlert[] };

type Permission = NotificationPermission | 'unsupported' | 'checking';
const permissionLabels: Record<Permission, string> = {
  default: 'Permissão ainda não concedida', granted: 'Permissão concedida', denied: 'Permissão bloqueada no dispositivo',
  unsupported: 'Notificações indisponíveis neste navegador', checking: 'Verificando o dispositivo',
};
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const localDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

async function request<T>(body?: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/billing-notifications', body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' });
  const payload = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || 'Não foi possível atualizar as notificações.');
  return payload;
}

function publicKeyBytes(value: string) {
  const encoded = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
}

export function BillingNotificationCenter({ onOpenPending, onOpenLicense }: { onOpenPending: () => void; onOpenLicense: (clientId: number) => void }) {
  const sendAtId = useId();
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<BillingPreferences>(defaultBillingPreferences);
  const [permission, setPermission] = useState<Permission>('checking');
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [registered, setRegistered] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);

  const refresh = useCallback(async () => {
    const data = await request<Inbox>();
    setInbox(data);
    return data;
  }, []);

  useEffect(() => {
    const poll = () => { if (document.visibilityState === 'visible') void refresh().catch(() => undefined); };
    poll();
    const interval = window.setInterval(poll, 60_000);
    document.addEventListener('visibilitychange', poll);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', poll); };
  }, [refresh]);

  const refreshDevice = async () => {
    if (!window.isSecureContext || !('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setPermission('unsupported');
      return;
    }
    setPermission(Notification.permission);
    const registration = await navigator.serviceWorker.getRegistration('/');
    const current = await registration?.pushManager.getSubscription() ?? null;
    setSubscription(current);
    setRegistered(current ? (await request<{ registered: boolean }>({ action: 'device', endpoint: current.endpoint })).registered : false);
  };

  const perform = async (action: string, callback: () => Promise<void>) => {
    setFeedback(null);
    setWorking(action);
    try { await callback(); }
    catch (error) { setFeedback({ text: error instanceof Error ? error.message : 'Ocorreu um erro ao atualizar a central.', error: true }); }
    finally { setWorking(null); }
  };

  const show = () => {
    setOpen(true);
    setPermission('checking');
    void perform('loading', async () => {
      setSettings((await refresh()).preferences);
      await refreshDevice();
    });
  };

  const enable = () => void perform('enabling', async () => {
    const key = inbox?.vapidPublicKey;
    if (!key) throw new Error('A configuração Web Push está indisponível.');
    const result = await Notification.requestPermission();
    setPermission(result);
    if (result !== 'granted') throw new Error('Autorize as notificações nas configurações do dispositivo.');
    await navigator.serviceWorker.register('/billing-push-worker.js', { scope: '/', updateViaCache: 'none' });
    const registration = await navigator.serviceWorker.ready;
    const applicationServerKey = publicKeyBytes(key);
    let current = await registration.pushManager.getSubscription();
    const oldKey = current?.options.applicationServerKey;
    if (current && (!oldKey || new Uint8Array(oldKey).length !== applicationServerKey.length
      || new Uint8Array(oldKey).some((byte, index) => byte !== applicationServerKey[index]))) {
      await request({ action: 'unsubscribe', endpoint: current.endpoint });
      await current.unsubscribe();
      current = null;
    }
    current ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    setSubscription(current);
    await request({ action: 'subscribe', subscription: current.toJSON() });
    setSettings((await refresh()).preferences);
    await refreshDevice();
    setFeedback({ text: 'Notificações ativadas neste aparelho.' });
  });

  const deviceAction = (action: 'unsubscribe' | 'test') => void perform(action, async () => {
    if (!subscription) return;
    await request({ action, endpoint: subscription.endpoint });
    if (action === 'unsubscribe') {
      await subscription.unsubscribe();
      await refreshDevice();
      setFeedback({ text: 'Inscrição removida deste aparelho.' });
    } else {
      setFeedback({ text: 'O teste foi encaminhado ao dispositivo.' });
    }
  });

  const mark = (id?: number) => void perform('read', async () => {
    await request(id === undefined ? { action: 'readAll' } : { action: 'read', id });
    await refresh();
  });
  const openPending = () => { setOpen(false); onOpenPending(); };
  const busy = working !== null;
  const unread = inbox?.unread ?? 0;
  const licenseAlerts = inbox?.appLicenses ?? [];
  const badge = unread + licenseAlerts.length;

  return <>
    <Button className="billing-notification-bell" aria-label={['Notificações', unread ? String(unread) + ' não lidas' : '',
      licenseAlerts.length ? String(licenseAlerts.length) + ' alertas de licenças' : ''].filter(Boolean).join(', ')}
      variant="outline" size="icon-lg" onClick={show}>
      <Bell />{badge > 0 && <span aria-hidden="true">{badge > 99 ? '99+' : badge}</span>}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="billing-notification-dialog">
        <DialogHeader>
          <DialogTitle>Central Inteligente de Cobranças</DialogTitle>
          <DialogDescription>Alertas diários de vencimentos e pagamentos em atraso.</DialogDescription>
        </DialogHeader>
        <div className="section-toolbar">
          <Button onClick={openPending}><MessageCircle />Cobranças pendentes</Button>
          <Button variant="outline" disabled={busy || !unread} onClick={() => mark()}><CheckCheck />Marcar todas como lidas</Button>
        </div>
        {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
        <section className="billing-notification-history" aria-label="Vencimentos de licenças">
          <h3>Vencimentos de licenças</h3>
          {!licenseAlerts.length && <p>Nenhuma licença vencida ou a vencer em até {appLicenseAlertDays} dias.</p>}
          {licenseAlerts.map(license => <article key={license.id}>
            <div><strong>{license.app} · {license.clientName}</strong>
              <p>{license.expired ? 'Vencida' : 'Próximo vencimento'} · {dateLabel(license.expiresOn)}{license.device ? ' · ' + license.device : ''}</p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => { setOpen(false); onOpenLicense(license.clientId); }}>Abrir cliente</Button>
          </article>)}
        </section>
        <section className="billing-notification-settings">
          <h3><Clock3 /> Horário e tipos de alerta</h3>
          <form className="stack-form" onSubmit={event => {
            event.preventDefault();
            void perform('settings', async () => {
              await request({ action: 'preferences', preferences: settings });
              await refresh();
              setFeedback({ text: 'Preferências de notificação salvas.' });
            });
          }}>
            <label className="toggle-row"><input type="checkbox" checked={settings.enabled} onChange={event => setSettings({ ...settings, enabled: event.target.checked })} /> Receber alertas diários</label>
            <label className="billing-notification-time" htmlFor={sendAtId}>Horário de Brasília <Input id={sendAtId} type="time" required value={settings.sendAt} onChange={event => setSettings({ ...settings, sendAt: event.target.value })} /></label>
            <fieldset className="billing-notification-types"><legend>Tipos de alertas</legend>
              {billingAlertTypes.map(type => <label key={type.key}><input type="checkbox" checked={settings[type.key]} onChange={event => setSettings({ ...settings, [type.key]: event.target.checked })} /> {type.label}</label>)}
            </fieldset>
            <Button type="submit" size="sm" variant="outline" disabled={busy || !inbox}>Salvar preferências</Button>
          </form>
        </section>
        <section className="billing-notification-settings">
          <h3><Smartphone /> Este aparelho</h3>
          <p>{permissionLabels[permission]}{registered ? ' · Inscrição ativa' : ''}</p>
          {permission === 'unsupported' && <p>No iPhone, abra o AR Gestor Pro pelo ícone da Tela de Início em iOS 16.4 ou superior.</p>}
          <div className="section-toolbar">
            {registered ? <Button size="sm" onClick={() => deviceAction('test')} disabled={busy || permission !== 'granted'}>Testar notificação</Button>
              : <Button size="sm" onClick={enable} disabled={busy || !inbox?.vapidPublicKey || permission === 'unsupported' || permission === 'denied' || permission === 'checking'}>Ativar neste aparelho</Button>}
            {subscription && <Button size="sm" variant="outline" disabled={busy} onClick={() => deviceAction('unsubscribe')}>Remover deste aparelho</Button>}
          </div>
        </section>
        <section className="billing-notification-history" aria-label="Histórico de notificações">
          <h3>Histórico</h3>
          {!inbox?.notifications.length && <p>{working === 'loading' ? 'Carregando…' : 'Nenhum alerta registrado.'}</p>}
          {inbox?.notifications.map(row => <article key={row.id} className={row.readAt ? '' : 'billing-notification-unread'}>
            <button type="button" className="billing-notification-entry" onClick={() => { if (!row.readAt) mark(row.id); openPending(); }}>
              <strong>{billingAlertText(row)}</strong>
              {row.late > 0 && <span>Em atraso {currency.format(row.overdueCents / 100)}</span>}
              <time dateTime={row.createdAt}>{localDate.format(new Date(row.createdAt))}</time>
            </button>
            {!row.readAt && <Button size="sm" variant="outline" disabled={busy} onClick={() => mark(row.id)}>Marcar como lida</Button>}
          </article>)}
        </section>
      </DialogContent>
    </Dialog>
  </>;
}
