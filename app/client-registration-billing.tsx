'use client';

import { useState, type ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CycleOptions, SubscriptionSummary } from '@/app/subscription-dialog';
import { addDaysToDateKey, isDateKey, saoPauloDateKey } from '@/lib/business-date';
import {
  advancePaymentDates, advancePaymentPrice, coverageSummary, creditEndBefore, creditLabels, creditLimits,
  cycleCharge, cycleLabel, cycleMonths, MAX_ADVANCE_MONTHS, paymentMethods,
  type BillingCycle, type Coverage, type CreditKind, type CreditUnit, type RegularCycle,
} from '@/lib/subscription-billing';

const paymentOptions = {
  none: 'A receber',
  first: 'Registrar primeiro recebimento',
  advance: 'Registrar pagamento antecipado',
} as const;
type PaymentMode = keyof typeof paymentOptions;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field-label"><span>{label}</span>{children}</label>;
}

export default function ClientRegistrationBilling({ canManage }: { canManage: boolean }) {
  const today = saoPauloDateKey();
  const [planName, setPlanName] = useState('');
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [nextCycle, setNextCycle] = useState<RegularCycle | ''>('');
  const [monthlyAmount, setMonthlyAmount] = useState('30');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('none');
  const [paidOn, setPaidOn] = useState(today);
  const [received, setReceived] = useState('');
  const [months, setMonths] = useState('1');
  const [startsOn, setStartsOn] = useState(today);
  const [accessOverride, setAccessOverride] = useState<string | null>(null);
  const [firstDue, setFirstDue] = useState(() => addDaysToDateKey(today, 30));
  const [laterDue, setLaterDue] = useState('');
  const [manualDue, setManualDue] = useState(false);
  const [withBenefit, setWithBenefit] = useState(false);
  const [benefitKind, setBenefitKind] = useState<CreditKind>('courtesy');
  const [benefitStartsOn, setBenefitStartsOn] = useState(today);
  const [benefitUnit, setBenefitUnit] = useState<CreditUnit>('days');
  const [benefitQuantity, setBenefitQuantity] = useState('7');
  const [benefitUntil, setBenefitUntil] = useState('');

  const custom = cycle === 'custom';
  const nextRegularCycle = nextCycle || (custom ? 'monthly' : cycle);
  const billedCycle = custom ? nextRegularCycle : cycle;
  const paymentMonths = paymentMode === 'first' ? cycleMonths[billedCycle] : Number(months);
  const hasPayment = canManage && paymentMode !== 'none';
  const hasBenefit = canManage && withBenefit;
  const hasCoverage = hasPayment || hasBenefit;
  const accessIsCustom = accessOverride !== null;
  const paidDates = hasPayment ? advancePaymentDates(startsOn, paymentMonths, startsOn > today ? startsOn : today, {
    mode: accessIsCustom ? 'custom' : 'automatic', accessUntil: accessOverride || undefined,
  }) : null;
  const actualBenefitStart = hasPayment ? paidDates?.nextDueDate ?? '' : benefitStartsOn;
  const benefitEnd = hasBenefit ? creditEndBefore(actualBenefitStart, benefitUnit, Number(benefitQuantity), benefitUntil) : null;
  const automaticDue = hasBenefit ? benefitEnd ?? '' : paidDates?.nextDueDate ?? '';
  const editableDue = !hasCoverage || custom || manualDue;
  const dueDate = hasCoverage ? (editableDue && laterDue ? laterDue : automaticDue) : firstDue;

  const price = hasPayment ? advancePaymentPrice(Number(monthlyAmount), paymentMonths, received) : null;
  const lastPayment = price && isDateKey(paidOn) && paidOn <= today ? { amount: price.receivedCents / 100, paidOn } : null;
  const periods: Coverage[] = [];
  const paidPeriod = lastPayment && paidDates && !paidDates.accessError && paidDates.paidEndsBefore >= today ? paidDates : null;
  if (paidPeriod) {
    periods.push({ startsOn, endsBefore: paidPeriod.paidEndsBefore, kind: 'paid', advance: paymentMode === 'advance' });
    if (paidPeriod.accessEndsBefore > paidPeriod.paidEndsBefore) {
      periods.push({ startsOn: paidPeriod.paidEndsBefore, endsBefore: paidPeriod.accessEndsBefore, kind: 'extension' });
    }
  }
  if (benefitEnd) periods.push({ startsOn: actualBenefitStart, endsBefore: benefitEnd, kind: benefitKind });
  const advance = paidPeriod && lastPayment && paymentMode === 'advance'
    ? { ...lastPayment, months: paymentMonths, startsOn, paidUntil: paidPeriod.paidUntil } : null;
  const coverage = coverageSummary({ dueDate, amount: Number(monthlyAmount) }, periods, today);
  const creditCount = periods.filter(period => period.kind !== 'paid').length;

  return <section className="client-registration-card stack-form" aria-labelledby="registration-billing-title">
    <h2 id="registration-billing-title">Assinatura inicial</h2>
    <div className="client-registration-subscription">
      <div className="stack-form">
        <div className="client-form-grid">
          {canManage && <Field label="Plano contratado"><Input name="planName" maxLength={191} value={planName}
            onChange={event => setPlanName(event.target.value)} /></Field>}
          <Field label="Valor mensal de referência (R$)">
            <Input name="amount" type="number" min="0" step="0.01" required value={monthlyAmount}
              onChange={event => setMonthlyAmount(event.target.value)} />
          </Field>
          {canManage && <>
            <Field label="Periodicidade inicial">
              <select name="cycle" value={cycle} onChange={event => setCycle(event.target.value as BillingCycle)}><CycleOptions custom /></select>
            </Field>
            <Field label="Periodicidade futura">
              <select name="nextRegularCycle" value={nextCycle} onChange={event => setNextCycle(event.target.value as RegularCycle | '')}>
                <option value="">{custom ? 'Padrão de 1 mês' : `Manter ciclo de ${cycleLabel(cycle)}`}</option><CycleOptions />
              </select>
            </Field>
          </>}
        </div>

        {canManage && <>
          <fieldset className="client-registration-payment stack-form">
            <legend>Recebimento inicial</legend>
            <div className="client-registration-modes">
              {Object.entries(paymentOptions).map(([mode, label]) => <label key={mode}>
                <input type="radio" name="initialPaymentMode" value={mode} checked={paymentMode === mode}
                  onChange={() => setPaymentMode(mode as PaymentMode)} />
                <span>{label}</span>
              </label>)}
            </div>
            <fieldset className="client-registration-payment-fields stack-form" disabled={!hasPayment}>
              <div className="client-form-grid">
                <Field label="Valor recebido (R$)"><Input name="paidAmount" inputMode="decimal" required value={received}
                  pattern="[0-9]{1,8}([,.][0-9]{1,2})?" title="Informe um valor com até duas casas decimais."
                  onChange={event => setReceived(event.target.value)} /></Field>
                <Field label="Forma de pagamento"><select name="paymentMethod" defaultValue="pix" required>
                  {Object.entries(paymentMethods).map(([method, label]) => <option key={method} value={method}>{label}</option>)}
                </select></Field>
                <Field label="Data do pagamento"><Input type="date" name="paidOn" value={hasPayment ? paidOn : ''} max={today} required
                  onChange={event => setPaidOn(event.target.value)} /></Field>
                <Field label="Meses pagos"><Input name="paymentMonths" type="number" min="1" max={MAX_ADVANCE_MONTHS} step="1" required
                  readOnly={paymentMode === 'first'} value={paymentMode === 'first' ? paymentMonths : hasPayment ? months : ''}
                  onChange={event => setMonths(event.target.value)} /></Field>
                <Field label="Início da cobertura"><Input name="coverageStartsOn" type="date" required value={hasPayment ? startsOn : ''}
                  onChange={event => setStartsOn(event.target.value)} /></Field>
                <Field label="Último dia coberto por pagamento"><Input type="date" readOnly value={paidDates?.paidUntil ?? ''} /></Field>
              </div>
              {hasPayment && <>
                <Field label="Observações do pagamento"><Textarea name="paymentReason" rows={2} maxLength={1000} /></Field>
                <label className="toggle-row">
                  <input type="checkbox" checked={accessIsCustom} onChange={event => setAccessOverride(event.target.checked ? '' : null)} />
                  <span>Personalizar último dia de acesso</span>
                </label>
                {accessIsCustom && <Field label="Último dia de acesso"><Input name="paymentAccessUntil" type="date" required
                  min={paidDates?.paidUntil} value={accessOverride || paidDates?.paidUntil || ''} onChange={event => setAccessOverride(event.target.value)} />
                  {paidDates?.accessError && <small className="text-destructive">{paidDates.accessError}</small>}
                </Field>}
              </>}
            </fieldset>
          </fieldset>

          <div className="client-registration-benefit stack-form">
            <label className="toggle-row">
              <input type="checkbox" name="withBenefit" value="yes" checked={withBenefit} onChange={event => setWithBenefit(event.target.checked)} />
              <span>Conceder cortesia ou prorrogar assinatura</span>
            </label>
            {hasBenefit && <>
              <div className="client-form-grid">
                <Field label="Tipo de benefício"><select name="benefitKind" value={benefitKind}
                  onChange={event => setBenefitKind(event.target.value as CreditKind)}>
                  {Object.entries(creditLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                </select></Field>
                <Field label="Início do benefício"><Input name="benefitStartsOn" type="date" required min={today} readOnly={hasPayment}
                  value={actualBenefitStart} onChange={event => setBenefitStartsOn(event.target.value)} /></Field>
                <Field label="Duração do benefício"><select name="benefitUnit" value={benefitUnit} onChange={event => {
                  const unit = event.target.value as CreditUnit;
                  setBenefitUnit(unit);
                  if (unit !== 'until') setBenefitQuantity(unit === 'days' ? '7' : '1');
                }}>
                  <option value="days">Dias</option><option value="months">Meses</option><option value="until">Até uma data</option>
                </select></Field>
                {benefitUnit === 'until' ? <Field label="Último dia do benefício"><Input type="date" name="benefitUntil" required
                  min={actualBenefitStart || today} value={benefitUntil} onChange={event => setBenefitUntil(event.target.value)} /></Field>
                  : <Field label={benefitUnit === 'days' ? 'Dias de benefício' : 'Meses de benefício'}><Input name="benefitQuantity" type="number"
                    min="1" max={creditLimits[benefitUnit]} step="1" required value={benefitQuantity}
                    onChange={event => setBenefitQuantity(event.target.value)} /></Field>}
              </div>
              <Field label="Motivo do benefício"><Input name="benefitReason" maxLength={1000} required /></Field>
            </>}
          </div>
        </>}

        {hasCoverage && !custom && <label className="toggle-row">
          <input type="checkbox" name="manualDue" value="yes" checked={manualDue} onChange={event => setManualDue(event.target.checked)} />
          <span>Personalizar próxima cobrança</span>
        </label>}
        <Field label="Próxima cobrança">
          <Input name="dueDate" type="date" readOnly={!editableDue} required={editableDue} value={dueDate}
            min={hasCoverage && editableDue ? automaticDue || undefined : undefined}
            onChange={event => hasCoverage ? setLaterDue(event.target.value) : setFirstDue(event.target.value)} />
        </Field>
      </div>

      <aside className="client-registration-summary stack-form" aria-labelledby="registration-summary-title">
        <h3 id="registration-summary-title">Resumo da assinatura</h3>
        <SubscriptionSummary draft details={{
          ...coverage, planName: planName.trim(), cycle, nextRegularCycle, dueDate,
          monthlyAmount: monthlyAmount === '' ? NaN : Number(monthlyAmount),
          cycleAmount: monthlyAmount === '' ? NaN : cycleCharge(Number(monthlyAmount), { nextRegularCycle }),
          lastPayment, lastPaidAt: null, blockStatus: 'active', billingStatus: 'normal', billingEndsAt: null,
          activeAdvance: advance && startsOn <= today ? advance : null,
          upcomingAdvance: advance && startsOn > today ? advance : null,
          grantedCredits: creditCount,
        }} />
      </aside>
    </div>
  </section>;
}
