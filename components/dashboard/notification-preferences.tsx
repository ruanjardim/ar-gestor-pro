'use client';

import { Clock3, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { billingAlertTypes, type BillingNotificationSettings, type BillingPreferences } from '@/lib/billing-alerts';
import { saoPauloTimeZone } from '@/lib/business-date';
import { requestNotification } from './notification-api';

const settingsRoute = '/api/billing-notifications';
const preferenceView = settingsRoute + '?view=preferences';
type Permission = NotificationPermission | 'unsupported' | 'checking';
const permissionLabels: Record<Permission, string> = {
  default: 'Permissão ainda não concedida',
  granted: 'Permissão concedida',
  denied: 'Permissão bloqueada no dispositivo',
  unsupported: 'Notificações indisponíveis neste navegador',
  checking: 'Verificando o dispositivo',
};

function publicKeyBytes(value: string) {
  const encoded = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
}

export function NotificationPreferences() {
  const timeId = useId();
  const [settings, setSettings] = useState<BillingPreferences | null>(null);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [permission, setPermission] = useState<Permission>('checking');
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [registered, setRegistered] = useState(false);
  const [busy, setBusy] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);

  const refreshDevice = useCallback(async (signal?: AbortSignal) => {
    if (!window.isSecureContext || !('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setPermission('unsupported');
      return;
    }
    setPermission(Notification.permission);
    const registration = await navigator.serviceWorker.getRegistration('/');
    const current = await registration?.pushManager.getSubscription() ?? null;
    if (signal?.aborted) return;
    setSubscription(current);
    const active = current ? (await requestNotification<{ registered: boolean }>(settingsRoute, {
      signal, body: { action: 'device', endpoint: current.endpoint },
    })).registered : false;
    if (!signal?.aborted) setRegistered(active);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const config = await requestNotification<BillingNotificationSettings>(preferenceView, { signal });
        if (signal.aborted) return;
        setSettings(config.preferences);
        setVapidPublicKey(config.vapidPublicKey);
        await refreshDevice(signal);
      } catch (error) {
        if (!signal.aborted) setFeedback({ text: error instanceof Error ? error.message : 'Não foi possível carregar as preferências.', error: true });
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [attempt, refreshDevice]);

  const perform = async (action: () => Promise<string>) => {
    setFeedback(null);
    setBusy(true);
    try { setFeedback({ text: await action() }); }
    catch (error) { setFeedback({ text: error instanceof Error ? error.message : 'Não foi possível atualizar as preferências.', error: true }); }
    finally { setBusy(false); }
  };

  const enable = () => void perform(async () => {
    if (!vapidPublicKey) throw new Error('A configuração Web Push está indisponível.');
    const result = await Notification.requestPermission();
    setPermission(result);
    if (result !== 'granted') throw new Error('Autorize as notificações nas configurações do dispositivo.');
    await navigator.serviceWorker.register('/billing-push-worker.js', { scope: '/', updateViaCache: 'none' });
    const registration = await navigator.serviceWorker.ready;
    const applicationServerKey = publicKeyBytes(vapidPublicKey);
    let current = await registration.pushManager.getSubscription();
    const oldKey = current?.options.applicationServerKey;
    if (current && (!oldKey || new Uint8Array(oldKey).length !== applicationServerKey.length
      || new Uint8Array(oldKey).some((byte, index) => byte !== applicationServerKey[index]))) {
      await requestNotification(settingsRoute, { body: { action: 'unsubscribe', endpoint: current.endpoint } });
      await current.unsubscribe();
      current = null;
    }
    current ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    setSubscription(current);
    await requestNotification(settingsRoute, { body: { action: 'subscribe', subscription: current.toJSON() } });
    const config = await requestNotification<BillingNotificationSettings>(preferenceView);
    setSettings(previous => previous ? { ...previous, enabled: config.preferences.enabled } : config.preferences);
    await refreshDevice();
    return 'Notificações ativadas neste aparelho.';
  });

  const deviceAction = (action: 'unsubscribe' | 'test') => {
    if (!subscription) return;
    void perform(async () => {
      await requestNotification(settingsRoute, { body: { action, endpoint: subscription.endpoint } });
      if (action === 'test') return 'O teste foi encaminhado ao dispositivo.';
      await subscription.unsubscribe();
      await refreshDevice();
      return 'Inscrição removida deste aparelho.';
    });
  };

  return <div className="notification-preferences">
    {feedback && (feedback.error
      ? <p className="notification-feedback" role="alert">{feedback.text}</p>
      : <output className="notification-feedback">{feedback.text}</output>)}
    <div className="notification-preferences-grid">
      <Card className="content-card notification-preference-card"><CardContent>
        <h2><Clock3 aria-hidden="true" /> Alertas diários de cobrança</h2>
        {settings ? <form className="stack-form" onSubmit={event => {
          event.preventDefault();
          void perform(async () => {
            const result = await requestNotification<{ preferences: BillingPreferences }>(settingsRoute, {
              body: { action: 'preferences', preferences: settings },
            });
            setSettings(result.preferences);
            return 'Preferências de notificação salvas.';
          });
        }}>
          <fieldset disabled={busy} className="notification-preference-fields">
            <label className="toggle-row">
              <input type="checkbox" checked={settings.enabled} onChange={event => setSettings({ ...settings, enabled: event.target.checked })} />
              Receber alertas diários
            </label>
            <div className="notification-schedule">
              <label className="field-label" htmlFor={timeId}><span>Horário de recebimento</span>
                <Input id={timeId} type="time" required value={settings.sendAt} onChange={event => setSettings({ ...settings, sendAt: event.target.value })} />
              </label>
              <dl><dt>Fuso horário</dt><dd>Brasília <small>({saoPauloTimeZone})</small></dd></dl>
            </div>
            <fieldset className="notification-alert-types">
              <legend>Tipos de alertas</legend>
              {billingAlertTypes.map(type => <label key={type.key}>
                <input type="checkbox" checked={settings[type.key]} onChange={event => setSettings({ ...settings, [type.key]: event.target.checked })} />
                {type.label}
              </label>)}
            </fieldset>
          </fieldset>
          <Button type="submit" disabled={busy}>Salvar preferências</Button>
        </form> : busy ? <output>Carregando preferências…</output>
          : <Button variant="outline" onClick={() => {
            setFeedback(null);
            setBusy(true);
            setAttempt(current => current + 1);
          }}>Tentar novamente</Button>}
      </CardContent></Card>
      <Card className="content-card notification-preference-card"><CardContent>
        <h2><Smartphone aria-hidden="true" /> Notificações neste aparelho</h2>
        <p>{permissionLabels[permission]}{registered ? ' · Inscrição ativa' : ''}</p>
        {permission === 'unsupported' && <p>No iPhone, abra o AR Gestor Pro pelo ícone da Tela de Início.</p>}
        {permission === 'denied' && <p>Para ativar, autorize as notificações deste site nas configurações do navegador ou do sistema.</p>}
        <div className="notification-device-actions">
          {registered ? <Button size="sm" onClick={() => deviceAction('test')} disabled={busy || permission !== 'granted'}>Testar notificação</Button>
            : <Button size="sm" onClick={enable} disabled={busy || !vapidPublicKey || (permission !== 'granted' && permission !== 'default')}>Ativar neste aparelho</Button>}
          {subscription && <Button size="sm" variant="outline" disabled={busy} onClick={() => deviceAction('unsubscribe')}>Remover deste aparelho</Button>}
        </div>
      </CardContent></Card>
    </div>
  </div>;
}
