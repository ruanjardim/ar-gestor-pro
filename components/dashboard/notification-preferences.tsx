'use client';

import { Clock3, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { requestNotification } from './notification-api';

const settingsRoute = '/api/billing-notifications';
const settingsView = settingsRoute + '?view=devices';
type Device = { id: number; label: string; registeredAt: string | null; lastContactAt: string | null; lastPushStatus: number | null };
type Diagnostics = { devices: Device[]; vapidPublicKey: string | null };
type Permission = NotificationPermission | 'unsupported' | 'checking';
const labels: Record<Permission, string> = {
  default: 'Aguardando autorização', granted: 'Concedida', denied: 'Bloqueada', unsupported: 'Indisponível', checking: 'Verificando…',
};
const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

function publicKeyBytes(value: string) {
  const encoded = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
}

function deviceEnvironment() {
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  const installed = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return { iOS, installed, supported: window.isSecureContext && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window
    && (!iOS || installed) };
}

export function NotificationPreferences() {
  const [settings, setSettings] = useState<Diagnostics | null>(null);
  const [permission, setPermission] = useState<Permission>('checking');
  const [current, setCurrent] = useState<number | null>(null);
  const [iPhoneNeedsInstall, setIPhoneNeedsInstall] = useState(false);
  const [worker, setWorker] = useState('Verificando…');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const subscription = useRef<PushSubscription | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const support = deviceEnvironment();
    setIPhoneNeedsInstall(support.iOS && !support.installed);
    const config = await requestNotification<Diagnostics>(settingsView, { signal });
    if (signal?.aborted) return;
    setSettings(config);
    if (!support.supported) {
      setPermission('unsupported');
      setWorker('Indisponível neste contexto');
      return;
    }
    setPermission(Notification.permission);
    let active = await navigator.serviceWorker.getRegistration('/');
    if (!active?.active) {
      setWorker('Preparando…');
      active = await navigator.serviceWorker.register('/billing-push-worker.js', { scope: '/', updateViaCache: 'none' });
      if (!active.active) {
        const timeout = new Promise<never>((_, reject) => { window.setTimeout(() => reject(new Error('O Service Worker demorou a iniciar.')), 7000); });
        try { active = await Promise.race([navigator.serviceWorker.ready, timeout]); }
        catch { if (!signal?.aborted) setWorker('Não iniciou'); return; }
      }
    } else {
      void active.update().catch(() => undefined);
    }
    if (signal?.aborted) return;
    registration.current = active;
    setWorker('Ativo');
    const registered = await active.pushManager.getSubscription();
    if (signal?.aborted) return;
    subscription.current = registered;
    const device = registered ? await requestNotification<{ id: number | null }>(settingsRoute, {
      signal, body: { action: 'device', endpoint: registered.endpoint },
    }) : null;
    if (!signal?.aborted) setCurrent(device?.id ?? null);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const check = () => void refresh(controller.signal).catch(error => {
      if (!controller.signal.aborted) setFeedback({ text: error instanceof Error ? error.message : 'Não foi possível diagnosticar o dispositivo.', error: true });
    });
    check();
    window.addEventListener('focus', check);
    return () => { controller.abort(); window.removeEventListener('focus', check); };
  }, [refresh]);

  async function perform(action: () => Promise<string>) {
    setFeedback(null);
    setBusy(true);
    try { setFeedback({ text: await action() }); }
    catch (error) { setFeedback({ text: error instanceof Error ? error.message : 'Não foi possível atualizar o dispositivo.', error: true }); }
    finally { setBusy(false); }
  }

  function enable() {
    const active = registration.current;
    const vapid = settings?.vapidPublicKey;
    if (!active || !vapid) return;
    void perform(async () => {
      const state = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      setPermission(state);
      if (state !== 'granted') throw new Error('Autorize as notificações nas configurações deste dispositivo.');
      const applicationServerKey = publicKeyBytes(vapid);
      let existing = subscription.current;
      const previousKey = existing?.options.applicationServerKey;
      if (existing && (!current || !previousKey || new Uint8Array(previousKey).length !== applicationServerKey.length
        || new Uint8Array(previousKey).some((value, index) => value !== applicationServerKey[index]))) {
        await existing.unsubscribe();
        await requestNotification(settingsRoute, { body: { action: 'unsubscribe', endpoint: existing.endpoint } });
        existing = null;
      }
      const enrolled = existing ?? await active.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      await requestNotification(settingsRoute, { body: { action: 'subscribe', subscription: enrolled.toJSON() } });
      await refresh();
      return 'Inscrição ativa neste aparelho. Envie um teste para conferir a chegada na central do dispositivo.';
    });
  }

  function test() {
    const device = subscription.current;
    if (!device) return;
    void perform(async () => {
      await requestNotification(settingsRoute, { body: { action: 'test', endpoint: device.endpoint } });
      await refresh();
      return 'O serviço Web Push aceitou o teste. Confira se ele apareceu na central de notificações deste aparelho.';
    });
  }

  function remove(id: number) {
    void perform(async () => {
      await requestNotification(settingsRoute, { body: { action: 'removeDevice', id } });
      if (id === current) await subscription.current?.unsubscribe().catch(() => false);
      await refresh();
      return 'Inscrição removida.';
    });
  }

  const canEnable = Boolean(settings?.vapidPublicKey && worker === 'Ativo' && permission !== 'denied' && permission !== 'unsupported');
  return <div className="notification-preferences">
    {feedback && (feedback.error ? <p className="notification-feedback" role="alert">{feedback.text}</p>
      : <output className="notification-feedback">{feedback.text}</output>)}
    <div className="notification-preferences-grid">
      <Card className="content-card notification-preference-card"><CardContent>
        <h2><Smartphone aria-hidden="true"/>Este aparelho</h2>
        <dl className="notification-diagnostics">
          <div><dt>Web Push</dt><dd>{settings ? settings.vapidPublicKey ? 'Servidor disponível' : 'Servidor indisponível' : 'Verificando…'}</dd></div>
          <div><dt>Service Worker</dt><dd>{worker}</dd></div>
          <div><dt>Permissão de notificações</dt><dd>{labels[permission]}</dd></div>
          <div><dt>Inscrição</dt><dd>{current ? 'Ativa · dispositivo #' + current : 'Sem inscrição ativa'}</dd></div>
        </dl>
        {iPhoneNeedsInstall && <p>No iPhone com iOS 16.4 ou posterior, adicione o site à Tela de Início e abra pelo ícone do AR Gestor Pro para ativar.</p>}
        {permission === 'denied' && <p>Autorize o AR Gestor Pro nas configurações de notificações do sistema ou nas permissões do site no navegador.</p>}
        <div className="notification-device-actions">
          {!current && <Button size="sm" onClick={enable} disabled={busy || !canEnable}>Ativar neste aparelho</Button>}
          {current && <Button size="sm" onClick={test} disabled={busy || permission !== 'granted'}>Enviar notificação de teste</Button>}
          {current && <Button size="sm" variant="outline" disabled={busy || !canEnable} onClick={enable}>Atualizar inscrição</Button>}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform(async () => { await refresh(); return 'Diagnóstico atualizado.'; })}>
            Atualizar diagnóstico
          </Button>
        </div>
      </CardContent></Card>
      <Card className="content-card notification-preference-card"><CardContent>
        <h2><Clock3 aria-hidden="true"/>Horário dos alertas</h2>
        <p>Lembretes diários às 08h00, horário de Brasília. Confirmações de pagamento são processadas após o registro.</p>
        <p>No Android, confira também as notificações do aplicativo ou do navegador em Configurações. Sons e exibição na tela bloqueada seguem as regras do aparelho.</p>
      </CardContent></Card>
    </div>
    <Card className="content-card notification-preference-card"><CardContent>
      <h2>Dispositivos registrados</h2>
      {settings?.devices.length ? <ul className="notification-devices">
        {settings.devices.map(item => <li key={item.id}>
          <div>
            <strong>{item.label || 'Dispositivo'} #{item.id}{item.id === current ? ' · Atual' : ''}</strong>
            <small>{item.registeredAt ? 'Registro ' + date.format(new Date(item.registeredAt)) : 'Data de registro indisponível'}</small>
            <small>{item.lastContactAt ? 'Último envio aceito ' + date.format(new Date(item.lastContactAt)) : 'Sem envio aceito registrado'}
              {item.lastPushStatus !== null && (item.lastPushStatus < 200 || item.lastPushStatus >= 300) ? ' · Última tentativa com falha' : ''}</small>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => remove(item.id)}>Remover</Button>
        </li>)}
      </ul> : <p>{settings ? 'Nenhum dispositivo registrado nesta conta.' : 'Consultando inscrições…'}</p>}
    </CardContent></Card>
  </div>;
}
