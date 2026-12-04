'use client';

import { useState, type ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CycleOptions } from '@/app/subscription-dialog';
import { addDaysToDateKey, saoPauloDateKey } from '@/lib/business-date';
import { advancePaymentDates, cycleCharge, MAX_ADVANCE_MONTHS, paymentMethods, type BillingCycle, type RegularCycle } from '@/lib/subscription-billing';

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field-label"><span>{label}</span>{children}</label>;
}

export default function ClientRegistrationBilling({ canManage }: { canManage: boolean }) {
  const today = saoPauloDateKey();
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [nextCycle, setNextCycle] = useState<RegularCycle>('monthly');
  const [monthlyAmount, setMonthlyAmount] = useState('30');
  const [paymentReceived, setPaymentReceived] = useState(false);
  const [months, setMonths] = useState('1');
  const [startsOn, setStartsOn] = useState(today);
  const [firstDue, setFirstDue] = useState(() => addDaysToDateKey(today, 30));
  const [specificDue, setSpecificDue] = useState('');
  const dates = paymentReceived ? advancePaymentDates(startsOn, Number(months), startsOn > today ? startsOn : today) : null;
  const automaticDue = dates?.nextDueDate ?? '';
  const custom = cycle === 'custom';
  const automatic = paymentReceived && !custom;
  const dueDate = paymentReceived ? (custom && specificDue ? specificDue : automaticDue) : firstDue;
  const futureCharge = cycleCharge(Number(monthlyAmount), { nextRegularCycle: custom ? nextCycle : cycle });

  return <section className="client-registration-card stack-form" aria-labelledby="registration-billing-title">
    <h2 id="registration-billing-title">Assinatura e cobrança</h2>
    {canManage && <>
      <Field label="Plano contratado"><Input name="planName" maxLength={191} /></Field>
      <Field label="Intervalo entre cobranças">
        <select name="cycle" value={cycle} onChange={event => setCycle(event.target.value as BillingCycle)}><CycleOptions custom /></select>
      </Field>
      {custom && <Field label="Intervalo após essa cobrança">
        <select name="nextRegularCycle" value={nextCycle} onChange={event => setNextCycle(event.target.value as RegularCycle)}><CycleOptions /></select>
      </Field>}
    </>}
    <Field label="Valor mensal de referência (R$)">
      <Input name="amount" type="number" min="0" step="0.01" required value={monthlyAmount}
        onChange={event => setMonthlyAmount(event.target.value)} />
    </Field>
    {canManage && monthlyAmount && Number.isFinite(futureCharge) && <div className="client-registration-estimate">
      <span>Valor da próxima cobrança</span><strong>{currency.format(futureCharge)}</strong>
    </div>}
    {canManage && <label className="toggle-row">
      <input type="checkbox" name="paymentReceived" value="yes" checked={paymentReceived} onChange={event => setPaymentReceived(event.target.checked)} />
      <span>Registrar pagamento recebido</span>
    </label>}
    {paymentReceived && <div className="stack-form client-registration-payment">
      <div className="client-form-grid">
        <Field label="Valor recebido (R$)">
          <Input name="paidAmount" inputMode="decimal" required pattern="[0-9]{1,8}([,.][0-9]{1,2})?" title="Informe um valor com até duas casas decimais." />
        </Field>
        <Field label="Forma de pagamento"><select name="paymentMethod" defaultValue="pix" required>
          {Object.entries(paymentMethods).map(([method, label]) => <option key={method} value={method}>{label}</option>)}
        </select></Field>
        <Field label="Data do pagamento"><Input type="date" name="paidOn" defaultValue={today} max={today} required /></Field>
        <Field label="Meses pagos">
          <Input name="paymentMonths" type="number" min="1" max={MAX_ADVANCE_MONTHS} step="1" required value={months}
            onChange={event => setMonths(event.target.value)} />
        </Field>
        <Field label="Início da cobertura">
          <Input name="coverageStartsOn" type="date" required value={startsOn} onChange={event => setStartsOn(event.target.value)} />
        </Field>
        <Field label="Último dia de acesso pago"><Input type="date" readOnly value={dates?.paidUntil ?? ''} /></Field>
      </div>
      <Field label="Observações do pagamento"><Textarea name="paymentReason" rows={2} maxLength={1000} /></Field>
    </div>}
    <Field label="Próxima cobrança">
      <Input name="dueDate" type="date" readOnly={automatic} required={!automatic} value={dueDate}
        min={paymentReceived && custom ? automaticDue || undefined : undefined}
        onChange={event => paymentReceived ? setSpecificDue(event.target.value) : setFirstDue(event.target.value)} />
    </Field>
  </section>;
}
