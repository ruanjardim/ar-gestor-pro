'use client';

import { Clock3, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { requestNotification } from './notification-api';

const settingsRoute = '/api/billing-notifications';
const settingsView = settingsRoute + '?view=devices';
const workerPath = '/billing-push-worker.js?v=2';
type Device = {
  id: number;
  label: string;
  registeredAt: string | null;
  lastSyncedAt: string | null;
  lastContactAt: string | null;
  lastPushAt: string | null;
  lastPushStatus: number | null;
  lastPushReason: string | null;
};
type Diagnostics = { devices: Device[]; vapidPublicKey: string | null };
type Permission = NotificationPermission | 'unsupported' | 'checking';
const labels: Record<Permission, string> = {
  default: 'Aguardando autorização', granted: 'Concedida', denied: 'Bloqueada', unsupported: 'Indisponível', checking: 'Verificando…',
};
const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

function pushResult(device?: Device) {
  const status = device?.lastPushStatus;
  if (status == null) return 'Sem tentativa registrada';
  if (!status) return 'Sem resposta do serviço';
  if (status >= 200 && status < 300) return `HTTP ${status} · Aceito pelo serviço`;
  return `HTTP ${status} · ${device?.lastPushReason ?? 'Recusado pelo serviço'}`;
}

function diagnosticDate(value?: string | null) {
  return value ? date.format(new Date(value)) : '—';
}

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
  const [hasSubscription, setHasSubscription] = useState(false);
  const [needsRenewal, setNeedsRenewal] = useState(false);
  const [iPhoneNeedsInstall, setIPhoneNeedsInstall] = useState(false);
  const [worker, setWorker] = useState('Verificando…');
  const [workerInfo, setWorkerInfo] = useState<{ version: string; scope: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const manager = useRef<PushManager | null>(null);
  const subscription = useRef<PushSubscription | null>(null);
  const refreshSequence = useRef(0);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++refreshSequence.current;
    const stale = () => signal?.aborted || sequence !== refreshSequence.current;
    const support = deviceEnvironment();
    setIPhoneNeedsInstall(support.iOS && !support.installed);
    const config = await requestNotification<Diagnostics>(settingsView, { signal });
    if (stale()) return;
    setSettings(config);
    if (!support.supported) {
      setPermission('unsupported');
      setWorker('Indisponível neste contexto');
      return;
    }
    setPermission(Notification.permission);
    let active = await navigator.serviceWorker.getRegistration('/');
    if (!active?.active?.scriptURL.endsWith(workerPath)) {
      setWorker('Preparando…');
      active = await navigator.serviceWorker.register(workerPath, { scope: '/', updateViaCache: 'none' });
      if (!active.active) {
        const timeout = new Promise<never>((_, reject) => { window.setTimeout(() => reject(new Error('O Service Worker demorou a iniciar.')), 7000); });
        try { active = await Promise.race([navigator.serviceWorker.ready, timeout]); }
        catch { if (!stale()) setWorker('Não iniciou'); return; }
      }
    }
    if (stale()) return;
    if (!active?.active) {
      setWorker('Não iniciou');
      setWorkerInfo(null);
      return;
    }
    const script = new URL(active.active.scriptURL);
    setWorker('Ativo');
    setWorkerInfo({
      version: script.searchParams.get('v') ?? 'Sem versão no endereço',
      scope: new URL(active.scope).pathname,
    });
    const pushManager = (window as Window & { pushManager?: PushManager }).pushManager ?? active.pushManager;
    const registered = await pushManager.getSubscription();
    if (stale()) return;
    const device = registered ? await requestNotification<{ id: number | null; needsRenewal?: boolean }>(settingsRoute, {
      signal, body: { action: 'device', endpoint: registered.endpoint },
    }) : null;
    if (stale()) return;
    manager.current = pushManager;
    subscription.current = registered;
    setHasSubscription(Boolean(registered));
    const previousKey = registered?.options.applicationServerKey;
    const currentKey = config.vapidPublicKey ? publicKeyBytes(config.vapidPublicKey) : null;
    const keyChanged = previousKey && currentKey && (previousKey.byteLength !== currentKey.length
      || new Uint8Array(previousKey).some((byte, index) => byte !== currentKey[index]));
    const localExpiry = registered?.expirationTime;
    setNeedsRenewal(Boolean(device?.needsRenewal || keyChanged || (localExpiry != null && localExpiry <= Date.now())));
    setCurrent(device?.id ?? null);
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

  function syncDevice() {
    const pushManager = manager.current;
    const vapid = settings?.vapidPublicKey;
    if (!pushManager || !vapid || needsRenewal) return;
    void perform(async () => {
      const existing = subscription.current;
      // Safari exige iniciar a inscrição no toque que abre o pedido de permissão.
      let enrolled: PushSubscription;
      try {
        enrolled = existing ?? await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKeyBytes(vapid) });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          throw new Error('Autorize as notificações do AR Gestor Pro neste aparelho e tente novamente.');
        }
        throw error;
      } finally {
        setPermission(Notification.permission);
      }
      subscription.current = enrolled;
      setHasSubscription(true);
      try {
        await requestNotification(settingsRoute, { body: { action: 'subscribe', subscription: enrolled.toJSON() } });
      } finally {
        await refresh().catch(() => undefined);
      }
      return existing ? 'Inscrição sincronizada com o servidor.' : 'Inscrição ativa neste aparelho. Envie um teste para conferir a chegada.';
    });
  }

  function recreate() {
    const device = subscription.current;
    if (!device) return;
    void perform(async () => {
      await device.unsubscribe();
      subscription.current = null;
      setHasSubscription(false);
      setNeedsRenewal(false);
      setCurrent(null);
      try {
        await requestNotification(settingsRoute, { body: { action: 'unsubscribe', endpoint: device.endpoint } });
      } finally {
        await refresh().catch(() => undefined);
      }
      return 'Toque em Ativar neste aparelho para criar uma nova inscrição.';
    });
  }

  function test(id: number) {
    void perform(async () => {
      let result: { status: number };
      try {
        const endpoint = id === current ? subscription.current?.endpoint : null;
        result = await requestNotification<{ status: number }>(settingsRoute, {
          body: endpoint ? { action: 'test', endpoint } : { action: 'testDevice', id },
        });
      } finally {
        await refresh().catch(() => undefined);
      }
      return `O serviço Web Push aceitou o teste (HTTP ${result.status}). Confira a tela bloqueada ou a central de notificações do aparelho escolhido.`;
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
  const currentDevice = settings?.devices.find(item => item.id === current);
  return <div className="notification-preferences">
    {feedback && (feedback.error ? <p className="notification-feedback" role="alert">{feedback.text}</p>
      : <output className="notification-feedback">{feedback.text}</output>)}
    <div className="notification-preferences-grid">
      <Card className="content-card notification-preference-card"><CardContent>
        <h2><Smartphone aria-hidden="true"/>Este aparelho</h2>
        <dl className="notification-diagnostics">
          <div><dt>Web Push</dt><dd>{settings ? settings.vapidPublicKey ? 'Servidor disponível' : 'Servidor indisponível' : 'Verificando…'}</dd></div>
          <div><dt>Service Worker</dt><dd>{worker}</dd></div>
          {worker === 'Ativo' && workerInfo && <>
            <div><dt>Versão do Service Worker</dt><dd>{workerInfo.version}</dd></div>
            <div><dt>Escopo do Service Worker</dt><dd>{workerInfo.scope}</dd></div>
          </>}
          <div><dt>Permissão de notificações</dt><dd>{labels[permission]}</dd></div>
          <div><dt>Inscrição no navegador</dt><dd>{needsRenewal ? 'Precisa ser recriada' : hasSubscription ? 'Ativa' : 'Sem inscrição ativa'}</dd></div>
          <div><dt>Registro no servidor</dt><dd>{current === null ? 'Sem registro ativo' : 'Ativo · dispositivo #' + current}</dd></div>
          <div><dt>Última sincronização</dt><dd>{diagnosticDate(currentDevice?.lastSyncedAt ?? currentDevice?.registeredAt)}</dd></div>
          <div><dt>Último disparo</dt><dd>{diagnosticDate(currentDevice?.lastPushAt)}</dd></div>
          <div><dt>Resultado do último disparo</dt><dd>{pushResult(currentDevice)}</dd></div>
        </dl>
        {iPhoneNeedsInstall && <p>No iPhone com iOS 16.4 ou posterior, adicione o site à Tela de Início e abra pelo ícone do AR Gestor Pro para ativar.</p>}
        {permission === 'denied' && <p>Autorize o AR Gestor Pro nas configurações de notificações do sistema ou nas permissões do site no navegador.</p>}
        <div className="notification-device-actions">
          {!hasSubscription && <Button size="sm" onClick={syncDevice} disabled={busy || !canEnable}>Ativar neste aparelho</Button>}
          {hasSubscription && !needsRenewal && <Button size="sm" variant="outline" onClick={syncDevice} disabled={busy || !canEnable || permission !== 'granted'}>Sincronizar este aparelho</Button>}
          {current !== null && !needsRenewal && <Button size="sm" onClick={() => test(current)} disabled={busy || permission !== 'granted'}>Enviar notificação de teste</Button>}
          {hasSubscription && <Button size="sm" variant="outline" disabled={busy} onClick={recreate}>Recriar inscrição</Button>}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform(async () => { await refresh(); return 'Diagnóstico atualizado.'; })}>
            Atualizar diagnóstico
          </Button>
        </div>
      </CardContent></Card>
      <Card className="content-card notification-preference-card"><CardContent>
        <h2><Clock3 aria-hidden="true"/>Horário dos alertas</h2>
        <p>Lembretes individuais no horário de cadastro do cliente ou da conta, no horário de Brasília. Cadastros antigos sem horário registrado recebem alertas distribuídos entre 09h e 18h59. O resumo diário permanece no sininho às 08h; confirmações de pagamento são processadas após o registro.</p>
        <p>Para receber na tela bloqueada e com som, confira as permissões do AR Gestor Pro nas configurações de notificações do aparelho. No Android, a permissão pode aparecer com o nome do navegador.</p>
      </CardContent></Card>
    </div>
    <Card className="content-card notification-preference-card"><CardContent>
      <h2>Dispositivos registrados</h2>
      {!!settings?.devices.length && <p>Para testar a tela bloqueada, envie o teste para o celular a partir de outro aparelho conectado à sua conta.</p>}
      {settings?.devices.length ? <ul className="notification-devices">
        {settings.devices.map(item => <li key={item.id}>
          <div>
            <strong>{item.label || 'Dispositivo'} #{item.id}{item.id === current ? ' · Atual' : ''}</strong>
            <small>{item.registeredAt ? 'Registro ' + date.format(new Date(item.registeredAt)) : 'Data de registro indisponível'}</small>
            {item.lastPushAt && <small>Último disparo {diagnosticDate(item.lastPushAt)}</small>}
            <small>{pushResult(item)}</small>
            {item.lastContactAt && item.lastPushAt !== item.lastContactAt && <small>Último envio aceito {diagnosticDate(item.lastContactAt)}</small>}
          </div>
          <div className="notification-device-actions">
            {item.id !== current && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => test(item.id)}
              aria-label={`Enviar teste para ${item.label || 'dispositivo'} #${item.id}`}>Enviar teste</Button>}
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => remove(item.id)}>Remover</Button>
          </div>
        </li>)}
      </ul> : <p>{settings ? 'Nenhum dispositivo registrado nesta conta.' : 'Consultando inscrições…'}</p>}
    </CardContent></Card>
  </div>;
}
