'use client';

import { useCallback, useEffect, useState, type SyntheticEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { addDaysToDateKey, saoPauloDateKey } from '@/lib/business-date';
import { clientDisplayStatus } from '@/lib/client-status';
import {
  advancePaymentDates, advancePaymentPrice, advanceReferenceCents, creditLabels, creditLimits, cycleLabel, cycleMonths, MAX_ADVANCE_MONTHS, paymentMethods,
  regularChargeType, subscriptionChargeLabels, subscriptionFinancialLabels, unpaidCycleStatus,
  type BillingCycle, type CreditKind, type RegularCycle, type SubscriptionChargeType, type SubscriptionFinancialStatus,
} from '@/lib/subscription-billing';
import type { BillingOperation } from '@/lib/subscription-planning';
import type { BillingPreview, subscriptionDetails } from '@/lib/subscription-service';
import type { SubscriptionReversalPreview } from '@/lib/subscription-reversal';

export type SubscriptionView = 'overview' | 'history' | 'reverse' | BillingOperation;
type Details = Awaited<ReturnType<typeof subscriptionDetails>>;
type OperationFields = Record<string, FormDataEntryValue>;
type Prepared = { preview: BillingPreview; fields: OperationFields; requestId: string };
type PreparedReversal = { preview: SubscriptionReversalPreview; requestId: string };
type ChargeDecisions = Record<string, string>;

const endpoint = '/api/clients/subscription';
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const actions: Record<BillingOperation, string> = {
  advance: 'Registrar pagamento antecipado', cycle: 'Alterar periodicidade', due: 'Alterar vencimento',
  credit: 'Conceder cortesia ou prorrogar assinatura', renew: 'Receber e renovar',
  financial: 'Registrar situação financeira', operation: 'Alterar situação da assinatura',
};
const eventLabels: Record<string, string> = {
  create: 'Assinatura cadastrada',
  initial_payment: 'Primeiro recebimento',
  advance: 'Pagamento antecipado', cycle: 'Alteração de periodicidade', due: 'Alteração de vencimento',
  credit: 'Benefício concedido', renew: 'Recebimento e renovação', relief: 'Alteração de isenção', cancel_charge: 'Cobrança planejada cancelada',
  reverse_payment: 'Pagamento estornado', restore_charge: 'Cobrança planejada reaberta', reverse_credit: 'Prorrogação estornada',
  cycle_relief: 'Benefício no ciclo de cobrança', one_off: 'Cobrança avulsa', operation: 'Situação da assinatura alterada',
};
const receiptStatuses: Record<string, string> = {
  realized: 'Recebido', planned: 'Planejado', cancelled: 'Cancelado', reversed: 'Estornado', reversal: 'Estorno',
};
const formatDate = (value: string | null | undefined) =>
  value ? value.slice(0, 10).split('-').reverse().join('/') : '—';
const formatTimestamp = (value: string) => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const differenceLabel = (cents: number | undefined) => cents && cents > 0 ? 'Desconto concedido'
  : cents && cents < 0 ? 'Valor acima da referência' : 'Diferença comercial';
const formatCents = (cents: number | null | undefined) => cents == null ? '—' : currency.format(cents / 100);
const formatMoney = (value: number) => Number.isFinite(value) ? currency.format(value) : '—';
const financialColors: Record<SubscriptionFinancialStatus, string> = {
  pending: 'today', paid: 'paid', overdue: 'vencido', courtesy: 'courtesy', exempt: 'exempt',
};
const operationalLabels = {
  active: 'Ativa', temporary_blocked: 'Suspensa', cancelled: 'Cancelada', permanently_blocked: 'Bloqueio definitivo',
};
type OperationalStatus = keyof typeof operationalLabels;
type ChargeChoice = { type: SubscriptionChargeType; status: SubscriptionFinancialStatus; dueDate: string;
  eventId?: number; previousChargeId?: number; reversible?: boolean };

function closedCharge(event: Details['events'][number], today: string): ChargeChoice | null {
  const state = event.afterState as { charge?: ChargeChoice; cycle?: RegularCycle; receipt?: { months?: number } };
  if (state.charge && (!event.reversalId || event.action === 'one_off')) {
    return { ...state.charge, eventId: event.id, reversible: Boolean(event.financialTransactionId && !event.reversalId),
      status: event.reversalId ? unpaidCycleStatus(state.charge.dueDate, today) : state.charge.status };
  }
  if (event.reversalId || !event.startsOn || !event.coverageKind || event.action === 'credit') return null;
  return {
    type: event.action === 'initial_payment' ? 'initial' : state.cycle ? regularChargeType(state.cycle) : 'contracted',
    dueDate: event.startsOn, status: event.coverageKind === 'exempt' ? 'exempt' : event.coverageKind === 'paid' ? 'paid' : 'courtesy',
    eventId: event.id, reversible: Boolean(event.financialTransactionId),
  };
}

async function request<T>(path: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { ...init, cache: 'no-store', signal });
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || 'Não foi possível concluir a operação.');
  return body;
}

const post = <T,>(body: Record<string, unknown>) => request<T>(endpoint, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field-label"><span>{label}</span>{children}</label>;
}

export function CycleOptions({ custom = false }: { custom?: boolean }) {
  return <>
    {(Object.keys(cycleMonths) as RegularCycle[]).map(cycle => <option key={cycle} value={cycle}>{cycleLabel(cycle)}</option>)}
    {custom && <option value="custom">{cycleLabel('custom')}</option>}
  </>;
}

type SummaryDetails = Pick<Details, 'planName' | 'monthlyAmount' | 'cycle' | 'nextRegularCycle' | 'cycleAmount' | 'dueDate'
  | 'activeAdvance' | 'upcomingAdvance' | 'lastPayment' | 'lastPaidAt' | 'blockStatus' | 'billingStatus' | 'billingEndsAt'
  | 'kind' | 'accessUntil' | 'legacyAccessUntil' | 'paidUntil' | 'creditDays' | 'grantedCredits'>;

export function SubscriptionSummary({ details, draft = false }: { details: SummaryDetails; draft?: boolean }) {
  const advance = details.activeAdvance ?? details.upcomingAdvance;
  const status = clientDisplayStatus({
    ...details, coverage: { kind: details.kind, accessUntil: details.accessUntil, advancePaid: Boolean(details.activeAdvance) },
  });
  const blocked = status.key === 'temporary-blocked' || status.key === 'permanently-blocked' || status.key === 'cancelled';
  const scheduled = draft && !details.kind && !status.overdueDays;
  const futureStatus = details.paidUntil ? 'Cobertura paga programada' : details.creditDays ? 'Benefício programado' : 'A receber';
  const financial = scheduled ? futureStatus : status.overdueDays > 0 && status.key !== 'courtesy' && status.key !== 'exempt'
    ? 'Em atraso' : status.label;
  const lastPayment = details.lastPayment ? formatDate(details.lastPayment.paidOn) : details.lastPaidAt
    ? new Date(details.lastPaidAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
  const indefinite = details.billingStatus === 'exempt' && !details.billingEndsAt;
  const projectedAccess = !indefinite && !details.accessUntil && !blocked && details.legacyAccessUntil;
  return <div className="stack-form">
    {advance && <div>
      <span className="status status-covered">{details.activeAdvance ? 'PAGO ANTECIPADAMENTE' : 'COBERTURA PAGA FUTURA'}</span>
      {advance.months && <p>{advance.months} {advance.months === 1 ? 'mês pago antecipadamente' : 'meses pagos antecipadamente'}</p>}
    </div>}
    <dl className="subscription-summary">
    <div><dt>Plano contratado</dt><dd>{details.planName || 'Sem nome informado'}</dd></div>
    <div><dt>Valor mensal de referência</dt><dd>{formatMoney(details.monthlyAmount)}</dd></div>
    <div><dt>Periodicidade atual</dt><dd>{cycleLabel(details.cycle)}</dd></div>
    <div><dt>Periodicidade futura</dt><dd>{cycleLabel(details.nextRegularCycle)}</dd></div>
    <div><dt>Valor do próximo ciclo</dt><dd>{formatMoney(details.cycleAmount)}</dd></div>
    <div><dt>Último pagamento</dt><dd>{lastPayment}</dd></div>
    <div><dt>Valor do último pagamento</dt><dd>{details.lastPayment ? currency.format(details.lastPayment.amount) : '—'}</dd></div>
    {advance && <div><dt>Valor recebido para esta cobertura</dt><dd>{currency.format(advance.amount)} · {formatDate(advance.paidOn)}</dd></div>}
    {advance && <div><dt>Início da cobertura paga</dt><dd>{formatDate(advance.startsOn)}</dd></div>}
    {details.activeAdvance && details.upcomingAdvance && <div><dt>Próxima cobertura já paga</dt>
      <dd>{formatDate(details.upcomingAdvance.startsOn)} a {formatDate(details.upcomingAdvance.paidUntil)}</dd></div>}
    <div><dt>Próxima cobrança</dt><dd>{indefinite ? 'Isenção sem prazo' : formatDate(details.dueDate)}</dd></div>
    <div><dt>{projectedAccess ? 'Acesso previsto pelo vencimento' : 'Acesso válido até'}</dt><dd>{indefinite
      ? 'Isenção sem prazo' : formatDate(details.accessUntil ?? (projectedAccess || null))}</dd></div>
    <div><dt>Último dia coberto por pagamento</dt><dd>{details.paidUntil ? formatDate(details.paidUntil) : 'Sem cobertura paga registrada'}</dd></div>
    <div><dt>Créditos de acesso</dt><dd>{details.creditDays} {details.creditDays === 1 ? 'dia' : 'dias'}</dd></div>
    <div><dt>Benefícios concedidos</dt><dd>{details.grantedCredits}</dd></div>
    {draft && <><div><dt>Situação financeira</dt><dd><span className={`status status-${status.key}`}>{financial}</span></dd></div>
      <div><dt>Situação da assinatura</dt><dd>{blocked ? status.label : 'Ativa'}</dd></div></>}
    </dl>
  </div>;
}

function OperationForm({ action, details, busy, onPreview, financial, operation }: {
  action: BillingOperation; details: Details; busy: boolean; onPreview: (fields: OperationFields) => void;
  financial: ChargeChoice | null; operation: OperationalStatus | null;
}) {
  const [cycle, setCycle] = useState(details.cycle);
  const [startMode, setStartMode] = useState(details.accessUntil ? 'append' : 'date');
  const [startDate, setStartDate] = useState(saoPauloDateKey);
  const [months, setMonths] = useState('6');
  const [received, setReceived] = useState('');
  const [manualDates, setManualDates] = useState(false);
  const [customAccessDate, setCustomAccessDate] = useState<string | null>(null);
  const [customDueDate, setCustomDueDate] = useState<string | null>(null);
  const [unit, setUnit] = useState('days');
  const today = saoPauloDateKey();
  const advanceStart = startMode === 'append' ? details.advanceStartsOn : startDate;
  const dateMode = manualDates ? 'custom' : 'automatic';
  const dates = action === 'advance' ? advancePaymentDates(advanceStart, Number(months), details.advanceStartsOn, {
    mode: dateMode,
    accessUntil: manualDates ? customAccessDate ?? undefined : undefined,
    nextDueDate: manualDates ? customDueDate ?? undefined : undefined,
  }) : null;
  const reference = action === 'advance' ? advanceReferenceCents(details.monthlyAmount, Number(months)) : null;
  const price = action === 'advance' ? advancePaymentPrice(details.monthlyAmount, Number(months), received) : null;
  const advanceDatesInvalid = action === 'advance' && (!dates || dates.startError || dates.accessError || dates.dueError);
  const resetCustomDates = () => { setCustomAccessDate(null); setCustomDueDate(null); };
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (advanceDatesInvalid) return;
    onPreview(Object.fromEntries(new FormData(event.currentTarget)));
  };
  return <form className="stack-form" onSubmit={submit}>
    {action === 'financial' && financial && <>
      <dl className="subscription-summary">
        <div><dt>Tipo de cobrança</dt><dd>{subscriptionChargeLabels[financial.type]}</dd></div>
        <div><dt>Situação financeira</dt><dd>{subscriptionFinancialLabels[financial.status]}</dd></div>
        {financial.type !== 'one_off' && <div><dt>Vencimento do ciclo</dt><dd>{formatDate(financial.dueDate)}</dd></div>}
      </dl>
      <input name="chargeType" type="hidden" value={financial.type} />
      <input name="financialStatus" type="hidden" value={financial.status} />
      {financial.eventId && <input name="previousChargeId" type="hidden" value={financial.eventId} />}
      <div className="client-form-grid">
        {financial.type === 'one_off' && <Field label="Data da cobrança avulsa">
          <Input name="chargeDueDate" type="date" defaultValue={financial.dueDate} readOnly={Boolean(financial.eventId)} required />
        </Field>}
        {financial.status === 'paid' && <>
          {financial.type === 'one_off' ? <Field label="Valor recebido (R$)"><Input name="amount" type="number" min="0.01" step="0.01" required /></Field>
            : <Field label="Valor do ciclo"><Input readOnly value={formatMoney(details.cycleAmount)} /></Field>}
          <Field label="Data do pagamento"><Input name="paidOn" type="date" defaultValue={today} max={today} required /></Field>
          <Field label="Forma de pagamento"><select name="method" required defaultValue="">
            <option value="" disabled>Selecione</option>
            {Object.entries(paymentMethods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></Field>
        </>}
      </div>
      <Field label={financial.status === 'paid' ? 'Observação' : 'Motivo da concessão'}>
        <Textarea name="reason" rows={2} maxLength={1000} required={financial.status !== 'paid'} />
      </Field>
    </>}
    {action === 'operation' && operation && <>
      <p>Situação selecionada <strong>{operationalLabels[operation]}</strong></p>
      <input name="blockStatus" type="hidden" value={operation} />
    </>}
    {action === 'renew' && <p>Confirme o recebimento de {currency.format(details.cycleAmount)} para renovar o ciclo com vencimento em {formatDate(details.dueDate)}.</p>}
    {action === 'advance' && <>
      <div className="client-form-grid">
        <Field label="Valor recebido (R$)"><Input name="amount" type="number" min="0.01" step="0.01" value={received}
          onChange={event => setReceived(event.target.value)} required /></Field>
        <Field label="Data do pagamento"><Input name="paidOn" type="date" max={today} defaultValue={today} required /></Field>
        <Field label="Forma de pagamento"><select name="method" defaultValue="pix">
          {Object.entries(paymentMethods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field>
        <Field label="Meses contratados"><Input name="months" type="number" min="1" max={MAX_ADVANCE_MONTHS} step="1" value={months} required
          onChange={event => { setMonths(event.target.value); resetCustomDates(); }} /></Field>
        <Field label="Início da cobertura"><select name="startMode" value={startMode} onChange={event => { setStartMode(event.target.value); resetCustomDates(); }}>
          <option value="append">Adicionar ao final da cobertura</option><option value="date">Informar uma data</option>
        </select></Field>
        <Field label="Data de início"><Input name="startsOn" type="date" value={advanceStart} readOnly={startMode === 'append'} required
          aria-invalid={Boolean(dates?.startError)} aria-describedby={dates?.startError ? 'advance-start-error' : undefined}
          onChange={event => { setStartDate(event.target.value); resetCustomDates(); }} />
          {dates?.startError && <small id="advance-start-error" className="text-destructive" aria-live="polite">{dates.startError}</small>}
        </Field>
      </div>
      <dl className="subscription-summary" aria-live="polite">
        <div><dt>Valor total de referência</dt><dd>{formatCents(reference)}</dd></div>
        <div><dt>{differenceLabel(price?.differenceCents)}</dt><dd>{formatCents(price ? Math.abs(price.differenceCents) : null)}</dd></div>
      </dl>
      <input name="dateMode" type="hidden" value={dateMode} />
      <label className="toggle-row" htmlFor="advance-manual-dates">
        <input id="advance-manual-dates" type="checkbox" checked={manualDates} onChange={event => { setManualDates(event.target.checked); resetCustomDates(); }} />
        <span>Personalizar datas</span>
      </label>
      <div className="client-form-grid">
        <Field label="Último dia coberto por pagamento">
          <Input id="advance-paid-until" type="date" readOnly value={dates?.paidUntil ?? ''} className="bg-muted text-muted-foreground" />
        </Field>
        <Field label="Último dia de acesso">
          <Input name="accessUntil" type="date" value={dates?.accessUntil ?? ''} readOnly={!manualDates}
            className={!manualDates ? 'bg-muted text-muted-foreground' : undefined} aria-invalid={Boolean(dates?.accessError)}
            aria-describedby={dates?.accessError ? 'advance-access-error' : undefined}
            onChange={event => setCustomAccessDate(event.target.value)} />
          {dates?.accessError && <small id="advance-access-error" className="text-destructive" aria-live="polite">{dates.accessError}</small>}
        </Field>
        <Field label="Próximo vencimento">
          <Input name="nextDueDate" type="date" value={dates?.nextDueDate ?? ''} readOnly={!manualDates}
            className={!manualDates ? 'bg-muted text-muted-foreground' : undefined} aria-invalid={Boolean(dates?.dueError)}
            aria-describedby={dates?.dueError ? 'advance-due-error' : undefined}
            onChange={event => setCustomDueDate(event.target.value)} />
          {dates?.dueError && <small id="advance-due-error" className="text-destructive" aria-live="polite">{dates.dueError}</small>}
        </Field>
      </div>
      {!dates && <small className="text-destructive" aria-live="polite">Informe uma data de início válida e de 1 a {MAX_ADVANCE_MONTHS} meses para calcular as datas.</small>}
      {manualDates && <small className="text-muted-foreground">Dias extras de acesso são registrados como prorrogação sem cobrança.</small>}
      <div className="client-form-grid">
        <Field label="Ciclo após a cobertura paga"><select name="resumeCycle" defaultValue="keep">
          <option value="keep">Manter ciclo de {cycleLabel(details.nextRegularCycle)}</option><CycleOptions />
        </select></Field>
      </div>
      <Field label="Observações administrativas"><Textarea name="reason" rows={3} maxLength={1000} /></Field>
    </>}
    {action === 'cycle' && <div className="client-form-grid">
      <Field label="Plano contratado"><Input name="planName" maxLength={191} defaultValue={details.planName} /></Field>
      <Field label="Intervalo entre cobranças"><select name="cycle" value={cycle} onChange={event => setCycle(event.target.value as BillingCycle)}><CycleOptions custom /></select></Field>
      {cycle === 'custom' && <>
        <Field label="Data da próxima cobrança"><Input name="nextDueDate" type="date" defaultValue={details.dueDate} min={today} required /></Field>
        <Field label="Intervalo após essa cobrança"><select name="nextRegularCycle" defaultValue={details.nextRegularCycle}><CycleOptions /></select></Field>
      </>}
    </div>}
    {action === 'due' && <Field label="Novo vencimento"><Input name="nextDueDate" type="date" defaultValue={details.dueDate} min={today} required /></Field>}
    {action === 'credit' && <div className="client-form-grid">
      <Field label="Benefício"><select name="creditKind" defaultValue="courtesy">
        {Object.entries(creditLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></Field>
      <Field label="Prorrogar por"><select name="unit" value={unit} onChange={event => setUnit(event.target.value)}>
        <option value="days">Dias</option><option value="months">Meses</option><option value="until">Até uma data</option>
      </select></Field>
      {unit === 'until' ? <Field label="Último dia de acesso"><Input name="accessUntil" type="date" required /></Field>
        : <Field label={unit === 'days' ? 'Quantidade de dias' : 'Quantidade de meses'}><Input key={unit} name="quantity" type="number" min="1" max={unit === 'days' ? creditLimits.days : creditLimits.months} defaultValue={unit === 'days' ? '7' : '1'} required /></Field>}
    </div>}
    {action !== 'advance' && action !== 'renew' && action !== 'financial' && <Field label="Motivo da alteração"><Textarea name="reason" rows={3} maxLength={1000} required /></Field>}
    <Button type="submit" disabled={busy || Boolean(advanceDatesInvalid)}>{busy ? 'Calculando…' : 'Ver prévia'}</Button>
  </form>;
}

function Preview({ prepared, busy, canConfirm, decisions, receipt, onDecision, onReceipt, onCancel, onConfirm }: {
  prepared: Prepared; busy: boolean; canConfirm: boolean; decisions: ChargeDecisions; receipt: string;
  onDecision: (id: number, value: string) => void; onReceipt: (value: string) => void; onCancel: () => void; onConfirm: () => void;
}) {
  const { proposal, current, pending, matchingReceipts, alreadyRecordedReceipts, nextCycleAmount } = prepared.preview;
  const selectedReceipt = matchingReceipts.find(row => String(row.id) === receipt);
  const coverageStarts = proposal.coverage?.startsOn;
  const coverageEnds = proposal.accessExtension?.endsBefore ?? proposal.coverage?.endsBefore;
  const lastAccessDay = coverageEnds ? addDaysToDateKey(coverageEnds, -1) : null;
  const lastPaidDay = proposal.coverage?.kind === 'paid' ? addDaysToDateKey(proposal.coverage.endsBefore, -1) : null;
  return <section className="stack-form subscription-preview" aria-label="Prévia da alteração">
    <dl className="subscription-summary">
      <div><dt>Vencimento atual</dt><dd>{formatDate(proposal.previousDueDate)}</dd></div>
      <div><dt>Novo vencimento</dt><dd>{formatDate(proposal.nextDueDate)}</dd></div>
      <div><dt>Acesso vigente até</dt><dd>{current.accessUntil ? formatDate(current.accessUntil)
        : current.legacyAccessUntil ? `${formatDate(current.legacyAccessUntil)} (previsto)` : '—'}</dd></div>
      {proposal.action === 'advance' && <div><dt>Periodicidade atual</dt><dd>{cycleLabel(current.cycle)}</dd></div>}
      <div><dt>Ciclo da próxima cobrança</dt><dd>{cycleLabel(proposal.settings.nextRegularCycle)}</dd></div>
      <div><dt>Valor do próximo ciclo</dt><dd>{currency.format(nextCycleAmount)}</dd></div>
      <div><dt>Impacto no caixa</dt><dd>{selectedReceipt
        ? 'Vincular receita já realizada'
        : proposal.receipt ? `Recebimento de ${currency.format(proposal.receipt.amount)} em ${formatDate(proposal.receipt.paidOn)}` : 'Sem lançamento de receita'}</dd></div>
      {proposal.advancePrice && <>
        <div><dt>Valor total de referência</dt><dd>{formatCents(proposal.advancePrice.referenceCents)}</dd></div>
        <div><dt>{differenceLabel(proposal.advancePrice.differenceCents)}</dt><dd>{formatCents(Math.abs(proposal.advancePrice.differenceCents))}</dd></div>
      </>}
      {coverageStarts && <div><dt>Início da cobertura</dt><dd>{formatDate(coverageStarts)}</dd></div>}
      {lastPaidDay && <div><dt>Último dia coberto por pagamento</dt><dd>{formatDate(lastPaidDay)}</dd></div>}
      {lastAccessDay && <div><dt>Último dia de acesso</dt><dd>{formatDate(lastAccessDay)}</dd></div>}
      {proposal.accessExtension && <div><dt>Prorrogação sem cobrança a partir de</dt><dd>{formatDate(proposal.accessExtension.startsOn)}</dd></div>}
      {proposal.reason && <div className="subscription-reason"><dt>Motivo ou observação</dt><dd>{proposal.reason}</dd></div>}
    </dl>
    <section aria-label="Cobranças planejadas">
      <h3>Cobranças planejadas afetadas</h3>
      {pending.length ? pending.map(row => <Field key={row.id} label={`${row.description} · ${formatDate(row.transactionDate)} · ${currency.format(row.amount)}`}>
        <select value={decisions[row.id] ?? ''} onChange={event => onDecision(row.id, event.target.value)}>
          <option value="">Escolha o que fazer</option><option value="cancel">Cancelar e manter o registro</option>
          <option value="move">Reagendar para {formatDate(proposal.nextDueDate)}</option>
          {!row.coveredByPayment && <option value="keep">Manter como cobrança independente</option>}
        </select>
      </Field>) : <p>Nenhuma cobrança planejada requer revisão.</p>}
    </section>
    {alreadyRecordedReceipts.length > 0 && <p className="duplicate-form-error" role="alert">
      O Financeiro já tem pagamento vinculado com este valor em uma data próxima. Para confirmar outro pagamento, selecione um recebimento distinto.
    </p>}
    {matchingReceipts.length > 0 && <Field label="Recebimento encontrado no Financeiro">
      <select value={receipt} onChange={event => onReceipt(event.target.value)}>
        <option value="">Escolha como lançar</option>
        {matchingReceipts.map(row => <option key={row.id} value={row.id}>Vincular #{row.id} · {currency.format(row.amount)} · baixa em {formatDate(row.transactionDate)} · {row.description}</option>)}
        {alreadyRecordedReceipts.length === 0 && <option value="new">É outro pagamento. Criar uma nova receita</option>}
      </select>
    </Field>}
    {selectedReceipt && selectedReceipt.transactionDate !== proposal.receipt?.paidOn && <p>
      A baixa do lançamento #{selectedReceipt.id} é de {formatDate(selectedReceipt.transactionDate)}. A data informada para o pagamento da assinatura é {formatDate(proposal.receipt?.paidOn)}. Confira se é o mesmo recebimento.
    </p>}
    <div className="subscription-actions">
      <Button variant="outline" disabled={busy} onClick={onCancel}>Voltar à edição</Button>
      <Button disabled={busy || !canConfirm} onClick={onConfirm}>{busy ? 'Confirmando…'
        : selectedReceipt ? 'Vincular recebimento e registrar cobertura'
          : proposal.receipt && (proposal.action === 'financial' || proposal.action === 'advance') ? 'Confirmar e registrar pagamento' : 'Confirmar alteração'}</Button>
    </div>
  </section>;
}

function History({ details, busy, onMore }: { details: Details; busy: boolean; onMore: (section: 'events' | 'receipts') => void }) {
  return <div className="stack-form">
    <section>
      <h3>Recebimentos e cobranças</h3>
      {details.receipts.length ? <ul className="subscription-history">{details.receipts.map(receipt => <li key={receipt.id}>
        <strong>{receipt.description}</strong>
        <span>{formatDate(receipt.settledDate ?? receipt.transactionDate)} · {currency.format(receipt.status === 'reversal' ? -receipt.amount : receipt.amount)} · {receiptStatuses[receipt.status] ?? receipt.status}</span>
      </li>)}</ul> : <p>Nenhum lançamento vinculado a este cliente.</p>}
      {details.nextReceipt && <Button variant="outline" size="sm" disabled={busy} onClick={() => onMore('receipts')}>Mostrar mais lançamentos</Button>}
    </section>
    <section>
      <h3>Coberturas e alterações administrativas</h3>
      {details.events.length ? <ul className="subscription-history">{details.events.map(event => {
        const before = event.beforeState as { dueDate?: string; cycle?: BillingCycle; nextRegularCycle?: RegularCycle };
        const after = event.afterState as { dueDate?: string; cycle?: BillingCycle; nextRegularCycle?: RegularCycle; receipt?: {
          method: keyof typeof paymentMethods; months: number; paidOn?: string; bookedOn?: string;
        } };
        return <li key={event.id}>
          <strong>{event.coverageKind && event.coverageKind !== 'paid' ? creditLabels[event.coverageKind as CreditKind] : eventLabels[event.action]}
            {event.reversalId && ' · Estornado'}</strong>
          <span>{formatTimestamp(event.createdAt)} · {event.actorName || 'Operador removido'}</span>
          {event.startsOn && event.endsBefore && <span>Cobertura de {formatDate(event.startsOn)} até {formatDate(addDaysToDateKey(event.endsBefore, -1))}</span>}
          {before.dueDate && after.dueDate && before.dueDate !== after.dueDate && <span>Vencimento de {formatDate(before.dueDate)} para {formatDate(after.dueDate)}</span>}
          {before.cycle && after.cycle && before.cycle !== after.cycle && <span>Ciclo de {cycleLabel(before.cycle)} para {cycleLabel(after.cycle)}</span>}
          {before.cycle === after.cycle && before.nextRegularCycle && after.nextRegularCycle && before.nextRegularCycle !== after.nextRegularCycle
            && <span>Intervalo futuro de {cycleLabel(before.nextRegularCycle)} para {cycleLabel(after.nextRegularCycle)}</span>}
          {after.receipt && <span>{paymentMethods[after.receipt.method] ?? 'Forma não registrada'} · {after.receipt.months} mês(es)</span>}
          {after.receipt?.bookedOn && after.receipt.paidOn !== after.receipt.bookedOn
            && <span>Pagamento informado em {formatDate(after.receipt.paidOn)} · baixa no Financeiro em {formatDate(after.receipt.bookedOn)}</span>}
          {event.reason && <span>{event.reason}</span>}
        </li>;
      })}</ul> : <p>Nenhuma operação de assinatura registrada.</p>}
      {details.nextEvent && <Button variant="outline" size="sm" disabled={busy} onClick={() => onMore('events')}>Mostrar mais alterações</Button>}
    </section>
  </div>;
}

export default function SubscriptionDialog({ client, initialView, onClose, onSaved }: {
  client: { id: number; name: string }; initialView: SubscriptionView;
  onClose: () => void; onSaved: (message?: string) => Promise<void>;
}) {
  const [view, setView] = useState(initialView);
  const [details, setDetails] = useState<Details | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [reversal, setReversal] = useState<PreparedReversal | null>(null);
  const [decisions, setDecisions] = useState<ChargeDecisions>({});
  const [receipt, setReceipt] = useState('');
  const [selectedCharge, setSelectedCharge] = useState('open');
  const [chargeType, setChargeType] = useState<SubscriptionChargeType | null>(null);
  const [financial, setFinancial] = useState<ChargeChoice | null>(null);
  const [operation, setOperation] = useState<OperationalStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const action = view === 'renew' ? 'financial' : view;
  const url = `${endpoint}?clientId=${client.id}`;
  const load = useCallback((signal?: AbortSignal) => request<Details>(url, undefined, signal), [url]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(setDetails).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [load]);

  const changeView = (value: SubscriptionView) => { setView(value); setPrepared(null); setReversal(null); setError(''); };
  const preview = async (fields: OperationFields) => {
    if (!details || view === 'overview' || view === 'history' || view === 'reverse') return;
    setBusy(true);
    setError('');
    try {
      const payload = { ...fields, clientId: client.id, action,
        ...(action === 'financial' ? { expectedDueDate: details.dueDate } : {}) };
      const nextPreview = await post<BillingPreview>({ ...payload, stage: 'preview' });
      setPrepared({ preview: nextPreview, fields, requestId: crypto.randomUUID() });
      setDecisions({});
      setReceipt(nextPreview.matchingReceipts.length ? '' : 'none');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!prepared || !details || busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = await post<{ eventId: number }>({ ...prepared.fields, clientId: client.id, action, stage: 'commit',
        ...(action === 'financial' ? { expectedDueDate: details.dueDate } : {}),
        previewToken: prepared.preview.token, requestId: prepared.requestId, chargeDecisions: decisions,
        existingReceiptId: receipt === 'none' || receipt === 'new' ? null : Number(receipt),
        confirmNewReceipt: receipt === 'new',
      });
      setDetails(await load());
      setPrepared(null);
      setView('overview');
      setChargeType(null);
      if (action === 'financial') setSelectedCharge(String(saved.eventId));
      await onSaved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openReversal = async (eventId?: number) => {
    changeView('reverse');
    setBusy(true);
    try {
      const preview = await post<SubscriptionReversalPreview>({ clientId: client.id, action: 'reverse', stage: 'preview', eventId });
      setReversal({ preview, requestId: crypto.randomUUID() });
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const confirmReversal = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!reversal || busy) return;
    const reason = new FormData(event.currentTarget).get('reason');
    setBusy(true);
    setError('');
    try {
      await post({
        clientId: client.id, action: 'reverse', stage: 'commit', reason,
        eventId: reversal.preview.eventId, previewToken: reversal.preview.token, requestId: reversal.requestId,
      });
      setDetails(await load());
      changeView('overview');
      setSelectedCharge(reversal.preview.oneOff ? String(reversal.preview.eventId) : 'open');
      setChargeType(null);
      await onSaved('Pagamento revertido. O lançamento e a correção estão no histórico.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const more = async (section: 'events' | 'receipts') => {
    if (!details) return;
    setBusy(true);
    setError('');
    try {
      const page = await request<Details>(`${url}&${section === 'events' ? `beforeEvent=${details.nextEvent}` : `beforeReceipt=${details.nextReceipt}`}`);
      setDetails(section === 'events' ? { ...details, events: [...details.events, ...page.events], nextEvent: page.nextEvent }
        : { ...details, receipts: [...details.receipts, ...page.receipts], nextReceipt: page.nextReceipt });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };

  const canConfirm = !!prepared && prepared.preview.pending.every(row => Boolean(decisions[row.id])) && Boolean(receipt)
    && (!prepared.preview.alreadyRecordedReceipts.length || prepared.preview.matchingReceipts.some(row => String(row.id) === receipt));
  const recordedCharges = details?.events.map(event => closedCharge(event, details.today))
    .filter((item): item is ChargeChoice => item !== null) ?? [];
  const replacedCharges = new Set(recordedCharges.map(item => item.previousChargeId));
  const closedCharges = recordedCharges.filter(item => !replacedCharges.has(item.eventId));
  const closed = closedCharges.find(item => String(item.eventId) === selectedCharge);
  const baseCharge = closed ?? details?.openCharge;
  const choice: ChargeChoice | undefined = baseCharge && (chargeType === 'one_off'
    ? { type: 'one_off', status: 'pending', dueDate: details?.today ?? baseCharge.dueDate } : baseCharge);
  const candidate = closed?.reversible ? closed : !closed && !chargeType ? closedCharges.find(item => item.reversible) : undefined;
  const currentOperational = details ? clientDisplayStatus(details) : null;
  const currentOperation = details && (currentOperational?.isAutomaticBlock && details.blockStatus === 'active'
    ? 'permanently_blocked' : details.blockStatus as OperationalStatus);
  const beginFinancial = (status: SubscriptionFinancialStatus) => {
    if (!choice || status === choice.status) return;
    if (status === 'pending' && choice.reversible) void openReversal(choice.eventId);
    else {
      setFinancial({ ...choice, status });
      changeView('financial');
    }
  };
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="subscription-dialog">
      <DialogHeader>
        <DialogTitle>{view === 'overview' ? 'Gerenciar assinatura' : view === 'history' ? 'Histórico financeiro e de acesso'
          : view === 'reverse' ? 'Reverter pagamento' : actions[view]}</DialogTitle>
        <DialogDescription>{client.name} · Assinatura #{client.id}</DialogDescription>
      </DialogHeader>
      {error && <p className="duplicate-form-error" role="alert">{error}</p>}
      {!details && !error && <output>Carregando assinatura…</output>}
      {!details && error && <Button variant="outline" onClick={() => { setError(''); void load().then(setDetails).catch((failure: Error) => setError(failure.message)); }}>Tentar novamente</Button>}
      {details && choice && view === 'overview' && <>
        <div className="subscription-selectors">
          <Field label="Ciclo de cobrança"><select aria-label="Ciclo de cobrança" value={closed?.eventId ?? 'open'} onChange={event => {
            setSelectedCharge(event.target.value);
            setChargeType(null);
          }}>
            <option value="open">Em aberto · {formatDate(details.openCharge.dueDate)}</option>
            {closedCharges.map(item => <option key={item.eventId} value={item.eventId}>
              {subscriptionChargeLabels[item.type]} · {formatDate(item.dueDate)} · {subscriptionFinancialLabels[item.status]}
            </option>)}
          </select></Field>
          <Field label="Tipo de cobrança"><select aria-label="Tipo de cobrança" value={choice.type} disabled={Boolean(closed) || details.blockStatus === 'cancelled'}
            onChange={event => setChargeType(event.target.value === 'one_off' ? 'one_off' : null)}>
            {Object.entries(subscriptionChargeLabels).map(([value, label]) => (value !== 'contracted' || choice.type === value || details.openCharge.type === value)
              && <option key={value} value={value} disabled={value !== 'one_off' && value !== details.openCharge.type && value !== closed?.type}>{label}</option>)}
          </select></Field>
          <Field label="Situação financeira">
            <select aria-label="Situação financeira" className={`subscription-financial-select status-${financialColors[choice.status]}`}
              value={choice.status} disabled={details.blockStatus === 'cancelled' && !choice.reversible}
              onChange={event => beginFinancial(event.target.value as SubscriptionFinancialStatus)}>
              {Object.entries(subscriptionFinancialLabels).map(([value, label]) => <option key={value} value={value}
                disabled={value !== choice.status && (value === 'overdue'
                  || (choice.status === 'paid' ? value !== 'pending' || !choice.reversible
                    : choice.status === 'courtesy' || choice.status === 'exempt' || value === 'pending'))}>{label}</option>)}
            </select>
          </Field>
          <Field label="Situação da assinatura"><select aria-label="Situação da assinatura" value={currentOperation ?? 'active'} onChange={event => {
            setOperation(event.target.value as OperationalStatus);
            changeView('operation');
          }}>
            {Object.entries(operationalLabels).map(([value, label]) => (value !== 'permanently_blocked' || currentOperation === value)
              && <option key={value} value={value} disabled={value === 'permanently_blocked'
                || (value === 'active' && currentOperational?.isAutomaticBlock === true && details.blockStatus === 'active')}>
                {label}{value === 'permanently_blocked' && currentOperational?.isAutomaticBlock && ' (automático)'}
              </option>)}
          </select></Field>
        </div>
        {candidate && <div className="subscription-actions">
          <Button variant="outline" onClick={() => void openReversal(candidate.eventId)} disabled={busy}>Reverter pagamento</Button>
        </div>}
        <SubscriptionSummary details={details} />
        <div className="subscription-actions">
          <Button onClick={() => changeView('advance')} disabled={busy || details.blockStatus === 'cancelled'}>{actions.advance}</Button>
          <Button variant="outline" onClick={() => {
            setFinancial({ ...details.openCharge, status: 'paid' });
            changeView('financial');
          }} disabled={busy || details.blockStatus === 'cancelled' || details.openCharge.status === 'courtesy' || details.openCharge.status === 'exempt'}>{actions.renew}</Button>
          <Button variant="outline" onClick={() => changeView('cycle')} disabled={busy}>{actions.cycle}</Button>
          <Button variant="outline" onClick={() => changeView('due')} disabled={busy}>{actions.due}</Button>
          <Button variant="outline" onClick={() => changeView('credit')} disabled={busy || details.blockStatus === 'cancelled'}>{actions.credit}</Button>
          <Button variant="outline" onClick={() => changeView('history')} disabled={busy}>Consultar histórico financeiro</Button>
        </div>
      </>}
      {details && view === 'history' && <History details={details} busy={busy} onMore={section => void more(section)} />}
      {view === 'reverse' && (reversal ? <form className="stack-form" onSubmit={event => void confirmReversal(event)}>
        <dl className="subscription-summary">
          <div><dt>Ciclo a reverter</dt><dd>{subscriptionChargeLabels[reversal.preview.chargeType]} · {formatDate(reversal.preview.chargeDate)}</dd></div>
          <div><dt>Recebimento a estornar</dt><dd>{currency.format(reversal.preview.amount)} · {formatDate(reversal.preview.paidOn)}</dd></div>
          {!reversal.preview.oneOff && <div><dt>Vencimento a restaurar</dt><dd>{formatDate(reversal.preview.restoredDueDate)}</dd></div>}
          <div><dt>Situação financeira após o estorno</dt><dd>{subscriptionFinancialLabels[reversal.preview.restoredFinancialStatus]}</dd></div>
          {!reversal.preview.oneOff && <div><dt>Situação da assinatura após o estorno</dt><dd>{reversal.preview.restoredStatus}</dd></div>}
        </dl>
        <p>O estorno corrige o caixa e fica no histórico da assinatura. Para devolver um Pix recebido, use o procedimento de devolução bancária.</p>
        {reversal.preview.affectedCharges > 0 && <p>As cobranças alteradas por esse recebimento voltam às condições anteriores.</p>}
        <Field label="Motivo do estorno"><Textarea name="reason" rows={3} maxLength={250} required /></Field>
        <div className="subscription-actions">
          <Button type="submit" variant="destructive" disabled={busy}>{busy ? 'Estornando…' : 'Confirmar estorno'}</Button>
        </div>
      </form> : busy && <output>Consultando o recebimento…</output>)}
      {details && action !== 'overview' && action !== 'history' && action !== 'reverse' && <>
        <div hidden={Boolean(prepared)}><OperationForm key={view} action={action} details={details} busy={busy}
          financial={view === 'renew' ? { ...details.openCharge, status: 'paid' } : financial} operation={operation} onPreview={fields => void preview(fields)} /></div>
        {prepared && <Preview prepared={prepared} busy={busy} canConfirm={canConfirm} decisions={decisions} receipt={receipt}
          onDecision={(id, value) => setDecisions(previous => ({ ...previous, [id]: value }))}
          onReceipt={setReceipt} onCancel={() => { setPrepared(null); setError(''); }} onConfirm={() => void confirm()} />}
      </>}
      {view !== 'overview' && <Button className="subscription-back" variant="ghost" disabled={busy} onClick={() => changeView('overview')}>Voltar à assinatura</Button>}
    </DialogContent>
  </Dialog>;
}
