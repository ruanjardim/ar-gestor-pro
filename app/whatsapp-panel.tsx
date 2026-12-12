'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import { Check, Clock3, MessageCircle, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { OperationalTable } from '@/components/operational-table';
import type { ClientBillingStatus, ClientBlockStatus } from '@/lib/client-status';
import type { BillingCycle, Coverage } from '@/lib/subscription-billing';
import type { collectionClientSummary, collectionSummary } from '@/lib/whatsapp-collection-state';
import {
  collectionDate, collectionLabels, collectionMoney, collectionRules, collectionStates, collectionTemplateLanguage,
  collectionTemplates, normalizeCollectionPhone, type CollectionKind, type CollectionRules,
} from '@/lib/whatsapp-collection-rules';

export type BillingClient = {
  id: number;
  name: string;
  phone: string;
  whatsapp: string;
  telegramChatId: string | null;
  categoryId: number | null;
  categoryName: string | null;
  observation: string;
  dueDate: string;
  amount: number;
  blockStatus?: ClientBlockStatus;
  lastPaidAt?: string | null;
  billingStatus?: ClientBillingStatus;
  billingReason?: string;
  billingStartedAt?: string | null;
  billingEndsAt?: string | null;
  cycle?: BillingCycle;
  cycleAmount?: number;
  canSendCharge?: boolean;
  coverage?: { kind: Coverage['kind'] | null; accessUntil: string | null; advancePaid?: boolean };
};

type Summary = Awaited<ReturnType<typeof collectionSummary>>;
type ClientSummary = Awaited<ReturnType<typeof collectionClientSummary>>;
type Message = Summary['history'][number];
type PortfolioRow = Summary['near'][number] | Summary['payments'][number];
type Tab = 'near' | 'overdue' | 'payments' | 'queue' | 'history' | 'settings';

const endpoint = '/api/whatsapp/collections';
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const formatted = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '—';
const civilTime = (value: string) => collectionDate(value) + ' às ' + value.slice(11, 16);
const labelForState = (state: string) => collectionStates[state as keyof typeof collectionStates]
  ?? (state === 'manual_confirmed' ? 'Envio assistido confirmado' : state);
const labelForKind = (kind: string) => collectionLabels[kind as CollectionKind]
  ?? ({ due: 'Vencimento', late: 'Vencida', renew: 'Renovação', test: 'Teste' } as Record<string, string>)[kind] ?? kind;

async function collectionRequest<T>(query = '', body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + query, {
    cache: 'no-store', signal,
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || 'Não foi possível atualizar a Central de Cobranças.');
  return result;
}

function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <Card className={`content-card wa-collection-card ${className}`}><CardContent>{children}</CardContent></Card>;
}

function DeliveryStatus({ state }: { state: string }) {
  const tone = state === 'failed' ? 'vencido' : state === 'uncertain' ? 'hoje'
    : ['delivered', 'read', 'sent'].includes(state) ? 'em-dia' : 'proximo';
  return <span className={`status status-${tone}`}>{labelForState(state)}</span>;
}

function HistoryPager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  if (page === 1 && pages === 1) return null;
  return <nav className="wa-collection-actions" aria-label="Páginas do histórico">
    <Button size="sm" type="button" variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>Página anterior</Button>
    <span>Página {page} de {pages}</span>
    <Button size="sm" type="button" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>Próxima página</Button>
  </nav>;
}

function MessageTable({ rows, upcoming, onClient }: { rows: Message[]; upcoming?: boolean; onClient: (id: number) => void }) {
  if (!rows.length) return <p>{upcoming ? 'Nenhuma mensagem programada.' : 'Nenhuma atualização neste filtro.'}</p>;
  return <OperationalTable rows={rows} ordering={[]} searchText={row => [row.name, labelForKind(row.kind), labelForState(row.state)].join(' ')}
    searchLabel={upcoming ? 'Buscar mensagens programadas' : 'Buscar nesta página do histórico'}>{(visible, filtered) => visible.length ? (
      <Table className="responsive-table">
        <TableHeader><TableRow><TableHead>Cliente e mensagem</TableHead><TableHead>Horário</TableHead><TableHead>Situação</TableHead></TableRow></TableHeader>
        <TableBody>{visible.map(row => <TableRow key={row.id}>
          <TableCell data-label="Cliente e mensagem">
            <Button type="button" variant="link" size="sm" className="wa-client-link" onClick={() => onClient(row.clientId)}>{row.name || `Cliente #${row.clientId}`}</Button>
            <small>{labelForKind(row.kind)}{row.amountCents === null ? '' : ' · ' + collectionMoney(row.amountCents)}</small>
          </TableCell>
          <TableCell data-label="Horário">{upcoming ? civilTime(row.scheduledFor) : formatted(row.updatedAt)}
            {upcoming && row.nextAttemptAt && <small>Nova tentativa {formatted(row.nextAttemptAt)}</small>}
            {upcoming && row.dueDate && <small>Vencimento {collectionDate(row.dueDate)}</small>}
          </TableCell>
          <TableCell data-label="Situação"><DeliveryStatus state={row.state} />{row.reason && <small>{row.reason}</small>}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    ) : <p>{filtered ? 'Nenhuma mensagem encontrada na busca.' : 'Nenhuma mensagem registrada.'}</p>}</OperationalTable>;
}

function PortfolioTable({ rows, onClient, paid }: { rows: PortfolioRow[]; onClient: (id: number) => void; paid?: boolean }) {
  if (!rows.length) return <p>{paid ? 'Nenhum pagamento confirmado nos últimos sete dias.' : 'Nenhuma assinatura nesta situação.'}</p>;
  return <OperationalTable rows={rows} ordering={[]} searchText={row => row.name} searchLabel="Buscar cliente">{visible => visible.length ? (
    <Table className="responsive-table">
      <TableHeader><TableRow><TableHead>Cliente</TableHead><TableHead>{paid ? 'Confirmação' : 'Vencimento'}</TableHead><TableHead>{paid ? 'Valor recebido' : 'Saldo em aberto'}</TableHead></TableRow></TableHeader>
      <TableBody>{visible.map(row => <TableRow key={'id' in row ? row.id : row.clientId}>
        <TableCell data-label="Cliente"><Button type="button" variant="link" size="sm" className="wa-client-link" onClick={() => onClient(row.clientId)}>{row.name}</Button></TableCell>
        <TableCell data-label={paid ? 'Confirmação' : 'Vencimento'}>{'recordedAt' in row ? formatted(row.recordedAt) : collectionDate(row.dueDate)}</TableCell>
        <TableCell data-label={paid ? 'Valor recebido' : 'Saldo em aberto'}>{collectionMoney(row.cents)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
  ) : <p>Nenhum cliente encontrado na busca.</p>}</OperationalTable>;
}

function CollectionSettings({ settings, isMaster, busy, action }: {
  settings: Summary['settings']; isMaster: boolean; busy: boolean;
  action: (values: Record<string, unknown>, success: string) => Promise<void>;
}) {
  const [rules, setRules] = useState<CollectionRules>(settings.rules);
  const [enabled, setEnabled] = useState(settings.enabled);
  return <div className="wa-collection-settings">
    <Panel>
      <div className="wa-collection-heading">
        <div><h2>Conexão oficial da Meta</h2>
          <p>{settings.verified ? settings.displayPhone || 'Número comercial verificado' : settings.configured ? 'Aguardando verificação da conta' : 'Credenciais do número comercial pendentes no servidor'}</p>
        </div>
        {settings.verified && <Check aria-hidden="true" />}
      </div>
      <p>{settings.webhook ? 'Credenciais do webhook configuradas.' : 'Credenciais do webhook pendentes.'}
        {settings.verifiedAt && ' Última verificação em ' + formatted(settings.verifiedAt) + '.'}</p>
      {isMaster && <Button size="sm" type="button" variant="outline" disabled={busy || !settings.configured || !settings.webhook}
        onClick={() => void action({ action: 'verify' }, 'Conexão e modelos consultados na Meta.')}>
        <ShieldCheck aria-hidden="true" />Verificar conexão e modelos
      </Button>}
      <details><summary>Configuração do servidor e do webhook</summary>
        <p>Cadastre o token, os IDs da Meta e a empresa nas variáveis de ambiente. O webhook fica em <code>/api/whatsapp/webhook</code>. No painel da Meta, vincule o aplicativo à conta e assine o campo <code>messages</code>.</p>
      </details>
    </Panel>
    <Panel>
      <h2>Regras de envio</h2>
      <p>Horário de Brasília. A confirmação entra na fila depois do registro do pagamento, a partir do horário escolhido.</p>
      <form className="stack-form" onSubmit={event => {
        event.preventDefault();
        if (enabled && !settings.enabled && !window.confirm('Ativar o envio de cobranças por WhatsApp para os clientes que autorizaram?')) return;
        void action({ action: 'saveRules', rules, enabled }, 'Configuração da automação salva.');
      }}>
        <fieldset className="wa-rule-list" disabled={!isMaster || busy}>
          {collectionRules.map(key => <div className="wa-rule-row" key={key}>
            <label><input type="checkbox" checked={rules[key].enabled} onChange={event => {
              const checked = event.currentTarget.checked;
              setRules(current => ({ ...current, [key]: { ...current[key], enabled: checked } }));
            }} /> {collectionLabels[key]}</label>
            <Input type="time" aria-label={`Horário · ${collectionLabels[key]}`} required value={rules[key].time} onChange={event => {
              const time = event.currentTarget.value;
              setRules(current => ({ ...current, [key]: { ...current[key], time } }));
            }} />
          </div>)}
          <label className="wa-auto-toggle"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.currentTarget.checked)} />Ativar envios automáticos</label>
        </fieldset>
        {isMaster && <Button type="submit" disabled={busy}>Salvar regras</Button>}
      </form>
    </Panel>
    <Panel className="wa-collection-templates">
      <h2>Modelos de utilidade</h2>
      <p>Use estes nomes e parâmetros ao cadastrar os modelos em Português (Brasil) no Gerenciador do WhatsApp.</p>
      {(Object.keys(collectionTemplates) as CollectionKind[]).map(kind => {
        const template = collectionTemplates[kind];
        return <details key={kind}>
          <summary><span>{collectionLabels[kind]}</span><span>{settings.approved.includes(kind) ? 'Aprovado' : 'Aguardando aprovação'}</span></summary>
          <p><code>{template.name}</code> · {collectionTemplateLanguage}</p>
          <pre>{template.body}</pre>
          <ul>{template.samples.map((sample, index) => <li key={sample}><code>{`{{${index + 1}}}`}</code> {sample}</li>)}</ul>
        </details>;
      })}
    </Panel>
  </div>;
}

export default function WhatsAppPanel({ isMaster, allowed, initialTab = 'near', onClient, onAssisted }: {
  isMaster: boolean; allowed: boolean; initialTab?: Tab; onClient: (id: number) => void; onAssisted?: () => void;
}) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [filter, setFilter] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const query = '?' + new URLSearchParams({ page: String(historyPage), state: filter }).toString();
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    void collectionRequest<Summary>(query, undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setSummary(result); })
      .catch(error => { if (!controller.signal.aborted) setFeedback({ text: error.message, error: true }); });
    return () => controller.abort();
  }, [allowed, query]);

  async function action(values: Record<string, unknown> | null, success: string) {
    setBusy(true);
    setFeedback(null);
    try {
      if (values) await collectionRequest('', values);
      setSummary(await collectionRequest<Summary>(query));
      if (success) setFeedback({ text: success });
    } catch (error) { setFeedback({ text: error instanceof Error ? error.message : 'Falha ao atualizar a central.', error: true }); }
    finally { setBusy(false); }
  }

  const totals = summary?.totals ?? {};
  const delivered = (totals.delivered ?? 0) + (totals.read ?? 0);
  const metrics = [
    { title: 'Vencimentos próximos', total: summary?.near.length, key: 'near' },
    { title: 'Vencidos', total: summary?.overdue.length, key: 'overdue' },
    { title: 'Pagamentos confirmados', total: summary?.payments.length, key: 'payments' },
    { title: 'Mensagens programadas', total: totals.scheduled ?? 0, key: 'queue' },
    { title: 'Mensagens enviadas', total: (totals.sent ?? 0) + delivered, key: 'history', filter: 'sent' },
    { title: 'Mensagens entregues', total: delivered, key: 'history', filter: 'delivered' },
    { title: 'Falhas de envio', total: totals.failed ?? 0, key: 'history', filter: 'failed' },
  ] satisfies Array<{ title: string; total?: number; key: Tab; filter?: string }>;

  return <div className="wa-collection">
    <div className="wa-collection-heading">
      <div><h1>Central de Cobranças</h1><p>WhatsApp Business Cloud API</p></div>
      <div className="wa-collection-actions">
        {onAssisted && <Button type="button" variant="outline" onClick={onAssisted}><MessageCircle aria-hidden="true" />Cobranças pendentes</Button>}
        {allowed && <Button type="button" variant="outline" onClick={() => void action(null, '')} disabled={busy}><RefreshCw aria-hidden="true" />Atualizar</Button>}
      </div>
    </div>
    {feedback && <p className="notification-feedback" role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {!allowed && <Panel><p>A automação e o histórico financeiro ficam disponíveis para os perfis autorizados. Use Cobranças pendentes para preparar um envio assistido.</p></Panel>}
    {allowed && !summary && !feedback && <output>Carregando cobranças…</output>}
    {summary && <>
      <div className="wa-collection-run">
        <span className={`status ${summary.settings.enabled && summary.settings.verified ? 'status-em-dia' : 'status-proximo'}`}>
          {summary.settings.enabled && summary.settings.verified ? 'Automação ativa' : 'Automação inativa'}
        </span>
        {summary.settings.lastJobAt && <small>Última execução {formatted(summary.settings.lastJobAt)}</small>}
      </div>
      <div className="wa-collection-metrics">
        {metrics.map(item => <button type="button" key={item.title} aria-pressed={tab === item.key && (item.key !== 'history' || filter === item.filter)}
          onClick={() => { setTab(item.key); setFilter(item.filter ?? ''); setHistoryPage(1); }}>
          <span>{item.title}</span><strong>{item.total ?? 0}</strong>
        </button>)}
      </div>
      <Tabs value={tab} onValueChange={value => { setTab(value as Tab); if (value !== 'history') { setFilter(''); setHistoryPage(1); } }}>
        <TabsList variant="line" className="wa-collection-tabs" aria-label="Áreas da Central de Cobranças">
          <TabsTrigger value="near">Próximos</TabsTrigger><TabsTrigger value="overdue">Vencidos</TabsTrigger>
          <TabsTrigger value="payments">Pagamentos</TabsTrigger><TabsTrigger value="queue">Próximos disparos</TabsTrigger>
          <TabsTrigger value="history">Histórico</TabsTrigger><TabsTrigger value="settings">Configurações</TabsTrigger>
        </TabsList>
        <TabsContent value="near"><Panel><h2>Vencimentos nos próximos sete dias</h2><PortfolioTable rows={summary.near} onClient={onClient} /></Panel></TabsContent>
        <TabsContent value="overdue"><Panel><h2>Assinaturas vencidas com saldo em aberto</h2><PortfolioTable rows={summary.overdue} onClient={onClient} /></Panel></TabsContent>
        <TabsContent value="payments"><Panel><h2>Pagamentos confirmados nos últimos sete dias</h2><PortfolioTable rows={summary.payments} paid onClient={onClient} /></Panel></TabsContent>
        <TabsContent value="queue"><Panel><h2>Mensagens programadas</h2><MessageTable rows={summary.upcoming} upcoming onClient={onClient} /></Panel></TabsContent>
        <TabsContent value="history"><Panel>
          <div className="wa-collection-heading"><h2>Histórico de envios</h2>
            <label>Situação <select value={filter} onChange={event => { setFilter(event.currentTarget.value); setHistoryPage(1); }}>
              <option value="">Todas</option><option value="accepted">Aceitas pela Meta</option><option value="sent">Enviadas</option>
              <option value="delivered">Entregues e lidas</option><option value="failed">Falhas</option><option value="uncertain">A confirmar</option>
              <option value="canceled">Canceladas</option>
            </select></label>
          </div>
          <MessageTable key={filter + historyPage} rows={summary.history} onClient={onClient} />
          <HistoryPager page={historyPage} pages={summary.historyPages} onPage={setHistoryPage} />
        </Panel></TabsContent>
        <TabsContent value="settings"><CollectionSettings key={JSON.stringify([summary.settings.rules, summary.settings.enabled])}
          settings={summary.settings} isMaster={isMaster} busy={busy} action={action} /></TabsContent>
      </Tabs>
    </>}
  </div>;
}

export function NewCollectionConsent() {
  const [authorized, setAuthorized] = useState(false);
  const evidenceId = useId();
  return <fieldset className="wa-client-collection">
    <legend>Avisos pelo WhatsApp</legend>
    <label><input type="checkbox" name="waConsent" value="yes" checked={authorized} onChange={event => setAuthorized(event.currentTarget.checked)} /> O cliente autorizou avisos de cobrança e confirmação de pagamento.</label>
    {authorized && <>
      <label className="field-label" htmlFor={evidenceId}><span>Como o cliente autorizou</span><Input id={evidenceId} required minLength={4} maxLength={300} name="waEvidence" /></label>
      <label><input type="checkbox" name="waAutomatic" value="yes" /> Ativar cobranças automáticas para este cliente</label>
    </>}
  </fieldset>;
}

export function ClientCollectionSettings({ id, draftPhone }: { id: number; draftPhone: string }) {
  const [expanded, setExpanded] = useState(false);
  const [client, setClient] = useState<ClientSummary | null>(null);
  const [automatic, setAutomatic] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const evidenceId = useId();
  const query = '?clientId=' + id + '&page=' + historyPage;
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    void collectionRequest<ClientSummary>(query, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) { setClient(data); setAutomatic(data.automatic); }
    }).catch(error => { if (!controller.signal.aborted) setFeedback({ text: error.message, error: true }); });
    return () => controller.abort();
  }, [expanded, query]);
  async function load() {
    const data = await collectionRequest<ClientSummary>(query);
    setClient(data);
    setAutomatic(data.automatic);
  }
  async function perform(action: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await collectionRequest('', { action, clientId: id, automatic, phone: draftPhone, evidence });
      await load();
      setEvidence('');
      setAuthorized(false);
      setFeedback({ text: action === 'sendReminder' ? 'Lembrete programado. Acompanhe o envio no histórico.' : 'Preferências de WhatsApp atualizadas.' });
    } catch (error) { setFeedback({ text: error instanceof Error ? error.message : 'Não foi possível concluir a operação.', error: true }); }
    finally { setBusy(false); }
  }

  const matching = Boolean(client?.normalized && client.normalized === normalizeCollectionPhone(draftPhone));
  return <details className="wa-client-collection" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Autorização e histórico do WhatsApp</summary>
    {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {client && <>
      <p>{client.authorized ? 'Avisos autorizados em ' + formatted(client.consentAt)
        : client.revokedAt ? 'Autorização revogada em ' + formatted(client.revokedAt) : 'Sem autorização para o número atual.'}</p>
      {!matching && <p>Salve um WhatsApp válido no cadastro para ativar os avisos.</p>}
      {!client.authorized && <>
        <label><input type="checkbox" checked={authorized} disabled={busy || !matching} onChange={event => setAuthorized(event.currentTarget.checked)} /> O cliente autorizou avisos de cobrança e pagamento por WhatsApp.</label>
        {authorized && <label className="field-label" htmlFor={evidenceId}><span>Como o cliente autorizou</span><Textarea id={evidenceId} maxLength={300} rows={2} value={evidence} onChange={event => setEvidence(event.currentTarget.value)} /></label>}
      </>}
      {(client.authorized || authorized) && <label><input type="checkbox" checked={automatic} disabled={busy || !matching} onChange={event => setAutomatic(event.currentTarget.checked)} /> Ativar cobranças automáticas</label>}
      <div className="wa-collection-actions">
        {client.authorized ? <>
          <Button size="sm" type="button" variant="outline" disabled={busy || !matching || automatic === client.automatic} onClick={() => void perform('automatic')}>Salvar preferência</Button>
          <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => void perform('revoke')}>Revogar autorização</Button>
          <Button size="sm" type="button" disabled={busy || !matching} onClick={() => {
            if (window.confirm('Enviar um lembrete de cobrança pela API oficial para este WhatsApp?')) void perform('sendReminder');
          }}><Send aria-hidden="true" />Enviar lembrete</Button>
        </> : <Button size="sm" type="button" disabled={busy || !matching || !authorized || evidence.trim().length < 4}
          onClick={() => void perform('grant')}>Registrar autorização</Button>}
        <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => void load().catch(error => setFeedback({ text: error.message, error: true }))}>
          <RefreshCw aria-hidden="true" />Atualizar histórico
        </Button>
      </div>
      <h3>Mensagens deste cliente</h3>
      {client.history.length || client.previous.length ? <ul className="wa-client-history">
        {[...client.history, ...client.previous.map(row => ({ ...row, id: -row.id }))].map(row => <li key={row.id}>
          <span>{labelForKind(row.kind)} · {formatted(row.updatedAt)}</span><DeliveryStatus state={row.state} />
        </li>)}
      </ul> : <p>Nenhuma mensagem registrada.</p>}
      <HistoryPager page={historyPage} pages={client.historyPages} onPage={setHistoryPage} />
      {!!client.consentHistory.length && <details><summary>Registros de autorização</summary><ul className="wa-client-history">
        {client.consentHistory.map(row => <li key={row.id}><span>{row.action === 'granted' ? 'Concedida' : 'Revogada'} · {formatted(row.recordedAt)}</span><small>{row.evidence}</small></li>)}
      </ul></details>}
    </>}
    {expanded && !client && !feedback && <output><Clock3 aria-hidden="true" />Consultando cadastro…</output>}
  </details>;
}
