'use client';

import { ChevronLeft, ChevronRight, CircleHelp, QrCode, RefreshCw } from 'lucide-react';
import { type SubmitEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { centsMoney, dateLabel, EmptyFinance, FinanceCard, FinanceField } from '@/components/finance/finance-ui';
import { CopyPixValue, PixPaymentCode } from '@/components/finance/pix-payment-code';
import { efiChargeLabels } from '@/lib/efi-pix-rules';
import type { testEfiConnection } from '@/lib/efi-pix-service';
import type { pixDetail, pixSummary, projectPixCharge } from '@/lib/efi-pix-view';

type Summary = Awaited<ReturnType<typeof pixSummary>> | { enabled: false };
type Detail = Awaited<ReturnType<typeof pixDetail>>;
type Payment = Detail['payments'][number];
type Charge = ReturnType<typeof projectPixCharge>;
type Diagnosis = Awaited<ReturnType<typeof testEfiConnection>>;
type ClientOption = { id: number; name: string; dueDate: string };
const endpoint = '/api/finance/pix';
const timestamp = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const input = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value.trim() : '';
};
const payState: Record<string, string> = { applied: 'Confirmado', linked: 'Conciliado', review: 'Em revisão', unallocated: 'Em caixa, sem renovação' };

async function pixRequest<T>(query = '', body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + query, {
    cache: 'no-store', signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || 'Não foi possível acessar a integração Pix.');
  return result;
}

function ChargeStatus({ charge }: { charge: Charge }) {
  const tone = charge.status === 'completed' ? 'em-dia' : ['overdue', 'expired', 'failed'].includes(charge.status) ? 'vencido'
    : charge.status === 'review' ? 'hoje' : 'isento';
  return <span className={'status status-' + tone}>{efiChargeLabels[charge.status]}</span>;
}

function ConfirmedPayment({ payment, busy, submit }: {
  payment: Payment; busy: boolean; submit: (body: Record<string, unknown>) => Promise<void>;
}) {
  async function confirmFee(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = input(form, 'amount').replace(',', '.');
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(amount)) return;
    await submit({ action: 'fee', id: payment.id, amount: Number(amount).toFixed(2), date: input(form, 'date'),
      reference: input(form, 'reference'), confirmed: form.has('confirmed') });
  }
  return <article className="efi-payment-history">
    <strong>{payState[payment.state] ?? 'Em revisão'}</strong>
    <p>{timestamp.format(new Date(payment.paidAt))} · <code>{payment.reference}</code></p>
    <dl className="efi-facts">
      <div><dt>Valor bruto</dt><dd>{centsMoney(payment.grossCents)}</dd></div>
      <div><dt>Tarifa</dt><dd>{payment.feeSource && payment.feeCents !== null ? centsMoney(payment.feeCents) : 'A conciliar'}</dd></div>
      <div><dt>Valor líquido</dt><dd>{payment.netCents === null ? 'A conciliar' : centsMoney(payment.netCents)}</dd></div>
      {payment.receiptId && <div><dt>Lançamento</dt><dd>#{payment.receiptId}</dd></div>}
    </dl>
    {payment.reason && <p>{payment.reason}</p>}
    {payment.receiptId && !payment.feeSource && <details>
      <summary>Conciliar tarifa pelo extrato</summary>
      <form className="efi-form" onSubmit={confirmFee}>
        <FinanceField label="Tarifa efetiva (R$)"><Input name="amount" required inputMode="decimal" pattern="[0-9]{1,9}([,.][0-9]{1,2})?"/></FinanceField>
        <FinanceField label="Data da tarifa"><Input name="date" type="date" required/></FinanceField>
        <FinanceField label="Referência no extrato da Efí"><Input name="reference" required maxLength={160}/></FinanceField>
        <label className="efi-check"><input type="checkbox" name="confirmed" required/> Conferi o valor efetivo no extrato.</label>
        <Button type="submit" disabled={busy}>Registrar tarifa</Button>
      </form>
    </details>}
  </article>;
}

function ChargeDetail({ detail, busy, error, submit }: {
  detail: Detail; busy: boolean; error: string; submit: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [cancel, setCancel] = useState(false);
  const [mode, setMode] = useState('check');
  const active = ['active', 'overdue', 'creating', 'canceling'].includes(detail.status);
  const shareLink = detail.paymentPath && typeof window !== 'undefined' ? new URL(detail.paymentPath, window.location.origin).href : '';
  return <>
    <DialogHeader>
      <DialogTitle>Cobrança Pix · {detail.clientName}</DialogTitle>
      <DialogDescription>Mensalidade de {dateLabel(detail.dueDate)} · {centsMoney(detail.cents)}</DialogDescription>
    </DialogHeader>
    <div className="efi-actions"><ChargeStatus charge={detail}/><code className="efi-reference" aria-label="TXID">{detail.txid}</code></div>
    {error && <p role="alert" className="efi-alert">{error}</p>}
    {detail.result && <p className="finance-muted">{detail.result}</p>}
    {detail.code && detail.image && <PixPaymentCode code={detail.code} image={detail.image}/>}
    {shareLink && <div className="efi-share">
      <FinanceField label="Link de pagamento"><Input value={shareLink} readOnly onFocus={event => event.currentTarget.select()}/></FinanceField>
      <div className="efi-actions">
        <CopyPixValue value={shareLink}>Copiar link</CopyPixValue>
        <a href={detail.paymentPath ?? ''} target="_blank" rel="noreferrer">Abrir link</a>
      </div>
    </div>}
    <div className="efi-actions">
      <Button type="button" variant="outline" disabled={busy} onClick={() => void submit({ action: 'refresh', id: detail.id })}>
        <RefreshCw aria-hidden="true"/> Consultar Efí
      </Button>
      {active && <Button type="button" variant="outline" disabled={busy} onClick={() => setCancel(value => !value)}>Cancelar cobrança</Button>}
      {cancel && active && <Button type="button" variant="destructive" disabled={busy}
        onClick={() => void submit({ action: 'cancel', id: detail.id, confirmed: true })}>Confirmar cancelamento</Button>}
    </div>
    {detail.payments.map(payment => <ConfirmedPayment key={payment.id} payment={payment} busy={busy} submit={submit}/>)}
    <details>
      <summary>Conciliação manual</summary>
      <form className="efi-form" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({ action: 'reconcile', id: detail.id, reference: input(data, 'reference'), confirmed: data.has('confirmed'),
          ...(mode === 'link' ? { receiptId: input(data, 'receipt') } : mode === 'book' ? { bookWithoutRenewal: true } : {}) });
      }}>
        <FinanceField label="Identificador EndToEnd"><Input name="reference" required maxLength={32} pattern="E[0-9]{8}[A-Za-z0-9]{23}"
          defaultValue={detail.payments.find(payment => payment.state === 'review')?.reference}/></FinanceField>
        <FinanceField label="Operação de conciliação"><select value={mode} onChange={event => setMode(event.target.value)}>
          <option value="check">Consultar e aplicar se elegível</option>
          <option value="link">Vincular recebimento do Financeiro</option>
          <option value="book">Registrar no caixa sem renovar</option>
        </select></FinanceField>
        {mode === 'link' && <FinanceField label="Número do lançamento financeiro"><Input name="receipt" required inputMode="numeric" pattern="[0-9]+"/></FinanceField>}
        {mode !== 'check' && <label className="efi-check"><input type="checkbox" name="confirmed" required/> Confirmo a operação no Financeiro.</label>}
        <Button type="submit" disabled={busy}>Consultar pagamento</Button>
      </form>
    </details>
  </>;
}

export default function EfiPixPanel({ clients, isMaster, onChange }: {
  clients: readonly ClientOption[]; isMaster: boolean; onChange: () => void;
}) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [view, setView] = useState('all');
  const [page, setPage] = useState(1);
  const [clientId, setClientId] = useState('');
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null);
  const selected = clients.find(client => String(client.id) === clientId);
  useEffect(() => {
    const controller = new AbortController();
    void pixRequest<Summary>('?view=' + view + '&page=' + page, undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setSummary(data); })
      .catch(error => { if (!controller.signal.aborted) setError((error as Error).message); });
    return () => controller.abort();
  }, [view, page, revision]);

  async function open(id: number) {
    setBusy(true);
    setError('');
    try { setDetail(await pixRequest<Detail>('?charge=' + id)); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  async function submit(body: Record<string, unknown>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (body.action === 'diagnose') { setDiagnosis(await pixRequest<Diagnosis>('', body)); return; }
      if (body.action === 'registerWebhook') {
        const result = await pixRequest<{ registered: boolean }>('', body);
        setMessage(result.registered ? 'Webhook mTLS confirmado pela Efí.' : 'Cadastro em verificação. Consulte a conexão.');
        setDiagnosis(await pixRequest<Diagnosis>('', { action: 'diagnose' }));
        return;
      }
      const result = await pixRequest<{ id?: number }>('', body);
      const id = detail?.id ?? (body.action === 'create' ? result.id : undefined);
      if (id) setDetail(await pixRequest<Detail>('?charge=' + id));
      setMessage('Dados da cobrança atualizados.');
      onChange();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); setRevision(value => value + 1); }
  }

  return <section className="efi-panel" aria-labelledby="efi-panel-title">
    <div className="wa-collection-heading efi-heading">
      <div><h1 id="efi-panel-title">Cobranças Pix</h1><p className="finance-muted">Recebimentos pela Efí Bank</p></div>
      {summary?.enabled && <Button variant="outline" type="button" disabled={busy} onClick={() => void submit({ action: 'diagnose' })}>
        <CircleHelp aria-hidden="true"/> Testar conexão
      </Button>}
    </div>
    {error && !detail && <p role="alert" className="efi-alert">{error}</p>}
    {message && <output>{message}</output>}
    {!summary && !error && <output>Carregando cobranças Pix…</output>}
    {summary && !summary.enabled && <FinanceCard title="Integração Pix desativada">
      <p>Configure as credenciais e a conta de destino no ambiente de homologação para começar.</p>
    </FinanceCard>}
    {summary?.enabled && <>
      <FinanceCard title="Integração bancária">
        <dl className="efi-facts">
          <div><dt>Ambiente</dt><dd>{summary.environment === 'sandbox' ? 'Homologação' : 'Produção'}</dd></div>
          <div><dt>Conta de destino</dt><dd>{summary.account?.name || 'Conta bancária a configurar'}</dd></div>
          <div><dt>Conciliação</dt><dd>{summary.relayConfigured ? 'Consulta agendada e relay mTLS' : 'Consulta agendada'}</dd></div>
        </dl>
        {diagnosis && <div className="efi-diagnosis" aria-live="polite">
          <p>{diagnosis.missing.length ? 'Escopos pendentes ' + diagnosis.missing.join(', ') : 'Autenticação mTLS e consulta à Efí verificadas.'}</p>
          {diagnosis.webhookStatus === 'registered' && <p>Webhook mTLS cadastrado.</p>}
          {diagnosis.webhookStatus === 'different' && <p>A chave possui outro webhook na Efí.</p>}
          {isMaster && diagnosis.webhookStatus === 'available' && <Button type="button" variant="outline" disabled={busy}
            onClick={() => void submit({ action: 'registerWebhook', confirmed: true })}>Cadastrar webhook mTLS</Button>}
        </div>}
      </FinanceCard>
      <FinanceCard title="Emitir cobrança Pix">
        <form className="efi-actions efi-issue" onSubmit={event => {
          event.preventDefault();
          if (selected) void submit({ action: 'create', clientId: selected.id, dueDate: selected.dueDate });
        }}>
          <FinanceField label="Cliente"><select required value={clientId} onChange={event => setClientId(event.target.value)}>
            <option value="">Selecione o cliente</option>
            {clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select></FinanceField>
          {selected && <p className="finance-muted">Vencimento {dateLabel(selected.dueDate)}</p>}
          <Button type="submit" disabled={busy || !summary.account || !selected}><QrCode aria-hidden="true"/> Gerar Pix</Button>
        </form>
      </FinanceCard>
      <FinanceCard title="Histórico Pix">
        <div className="efi-actions efi-filter">
          <FinanceField label="Exibir"><select value={view} onChange={event => { setPage(1); setView(event.target.value); }}>
            <option value="all">Todas as cobranças</option><option value="active">Pendentes</option><option value="overdue">Vencidas</option>
            <option value="completed">Pagas</option><option value="expired">Expiradas</option><option value="canceled">Canceladas</option>
            <option value="review">Em revisão</option><option value="payments">Pagamentos e tarifas</option>
          </select></FinanceField>
        </div>
        {summary.charges.length ? <Table className="responsive-table enterprise-finance-table">
          <TableHeader><TableRow><TableHead>Cliente</TableHead><TableHead>Vencimento</TableHead><TableHead>Valor</TableHead>
            <TableHead>Situação</TableHead><TableHead>Ações</TableHead></TableRow></TableHeader>
          <TableBody>{summary.charges.map(charge => <TableRow key={charge.id}>
            <TableCell data-label="Cliente"><strong>{charge.clientName}</strong></TableCell>
            <TableCell data-label="Vencimento">{dateLabel(charge.dueDate)}</TableCell>
            <TableCell data-label="Valor">{centsMoney(charge.cents)}</TableCell>
            <TableCell data-label="Situação"><ChargeStatus charge={charge}/></TableCell>
            <TableCell data-label="Ações"><Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void open(charge.id)}>Ver cobrança</Button></TableCell>
          </TableRow>)}</TableBody>
        </Table> : summary.payments.length ? <Table className="responsive-table enterprise-finance-table">
          <TableHeader><TableRow><TableHead>Cliente</TableHead><TableHead>Pagamento</TableHead><TableHead>Bruto</TableHead>
            <TableHead>Tarifa</TableHead><TableHead>Líquido</TableHead><TableHead>Situação</TableHead><TableHead>Ações</TableHead></TableRow></TableHeader>
          <TableBody>{summary.payments.map(payment => <TableRow key={payment.id}>
            <TableCell data-label="Cliente"><strong>{payment.clientName}</strong></TableCell>
            <TableCell data-label="Pagamento">{timestamp.format(new Date(payment.paidAt))}</TableCell>
            <TableCell data-label="Bruto">{centsMoney(payment.grossCents)}</TableCell>
            <TableCell data-label="Tarifa">{payment.feeSource && payment.feeCents !== null ? centsMoney(payment.feeCents) : 'A conciliar'}</TableCell>
            <TableCell data-label="Líquido">{payment.netCents === null ? 'A conciliar' : centsMoney(payment.netCents)}</TableCell>
            <TableCell data-label="Situação">{payState[payment.state] ?? 'Em revisão'}</TableCell>
            <TableCell data-label="Ações"><Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void open(payment.chargeId)}>Ver cobrança</Button></TableCell>
          </TableRow>)}</TableBody>
        </Table> : <EmptyFinance>Nenhum registro na seleção atual.</EmptyFinance>}
        {summary.pages > 1 && <nav className="efi-actions efi-pages" aria-label="Páginas do histórico Pix">
          <Button type="button" size="icon-sm" variant="outline" aria-label="Página anterior" disabled={summary.page === 1} onClick={() => setPage(summary.page - 1)}><ChevronLeft/></Button>
          <span>Página {summary.page} de {summary.pages}</span>
          <Button type="button" size="icon-sm" variant="outline" aria-label="Próxima página" disabled={summary.page === summary.pages} onClick={() => setPage(summary.page + 1)}><ChevronRight/></Button>
        </nav>}
      </FinanceCard>
    </>}
    <Dialog open={detail !== null} onOpenChange={open => { if (!open) { setDetail(null); setError(''); } }}>
      {detail && <DialogContent className="efi-dialog"><ChargeDetail key={detail.id} detail={detail} busy={busy} error={error} submit={submit}/></DialogContent>}
    </Dialog>
  </section>;
}
