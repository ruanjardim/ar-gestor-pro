'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AccountOptions } from '@/components/finance/finance-dialog';
import { centsMoney, dateLabel, FinanceField } from '@/components/finance/finance-ui';
import { appLicenseStatuses, licenseEnd, type AppLicense, type AppLicenseDraft } from '@/lib/app-license';
import { saoPauloDateKey } from '@/lib/business-date';
import { generalAccount, type FinanceAccount } from '@/lib/enterprise-finance';
import { paymentMethods, type PaymentMethod } from '@/lib/subscription-billing';

export default function AppLicenseFields({ app, license, draft, accounts, onChange }: {
  app: string; license?: AppLicense; draft?: AppLicenseDraft;
  accounts: FinanceAccount[]; onChange: (draft?: AppLicenseDraft) => void;
}) {
  const today = saoPauloDateKey();
  const begin = (action: AppLicenseDraft['action']) => {
    const activatedOn = action === 'renew' ? license?.expiresOn ?? today : license?.activatedOn ?? today;
    const isExisting = action === 'revise' || action === 'receive';
    const mode = license?.status === 'exempt' ? 'exempt' : 'paid';
    const previousAccountId = license?.accountId ?? generalAccount.id;
    const previousAccount = accounts.find(account => account.id === previousAccountId);
    onChange({
      action, requestId: crypto.randomUUID(), expectedId: license?.id ?? null, mode, status: action === 'receive' ? 'paid' : 'pending',
      amount: license && license.amountCents > 0 ? ((action === 'receive' ? license.openCents : license.amountCents) / 100).toFixed(2) : '12,00',
      activatedOn, expiresOn: isExisting ? license?.expiresOn ?? licenseEnd(activatedOn) : licenseEnd(activatedOn),
      dueOn: isExisting ? license?.dueOn ?? activatedOn : activatedOn,
      paidOn: today, paymentMethod: license?.paymentMethod ?? '', accountId: previousAccount?.archivedAt ? '' : String(previousAccountId),
    });
  };
  const apply = (changes: Partial<AppLicenseDraft>) => { if (draft) onChange({ ...draft, ...changes }); };
  const exempt = draft?.mode === 'exempt';
  const receiving = draft?.action === 'receive';
  const paid = !exempt && draft?.status === 'paid';
  const accountName = [generalAccount, ...accounts].find(account => account.id === (license?.accountId ?? 0))?.name;
  return <section className="device-license-fields" aria-label="Licença anual do aplicativo">
    <div className="device-license-heading">
      <strong>Licença anual do aplicativo</strong>
      {license && <span className={'status status-' + (license.status === 'paid' ? 'em-dia' : license.status === 'pending' ? 'hoje' : 'isento')}>
        {appLicenseStatuses[license.status]}
      </span>}
    </div>
    {license && !draft && <dl className="device-license-summary">
      {license.status !== 'exempt' && <div><dt>Valor anual</dt><dd>{centsMoney(license.amountCents)}</dd></div>}
      <div><dt>Ativação</dt><dd>{dateLabel(license.activatedOn)}</dd></div>
      <div><dt>Vencimento da licença</dt><dd>{dateLabel(license.expiresOn)}</dd></div>
      {license.status === 'pending' && <div><dt>Em aberto</dt><dd>{centsMoney(license.openCents)} · {dateLabel(license.dueOn)}</dd></div>}
      {license.paidOn && <div><dt>Último pagamento</dt><dd>{dateLabel(license.paidOn)} · {accountName}</dd></div>}
      {license.paymentMethod && <div><dt>Forma de pagamento</dt><dd>{paymentMethods[license.paymentMethod as PaymentMethod]}</dd></div>}
    </dl>}
    {!draft && <div className="enterprise-finance-actions">
      {(!license || license.status === 'cancelled') && <Button type="button" variant="outline" size="sm" disabled={!app.trim()} onClick={() => begin('configure')}>Configurar cobrança anual</Button>}
      {license?.status === 'pending' && <Button type="button" variant="outline" size="sm" onClick={() => begin('receive')}>Registrar recebimento da licença</Button>}
      {license && (license.status === 'exempt' || (license.status === 'pending' && !license.hasPayments)) && <Button type="button" variant="outline" size="sm" onClick={() => begin('revise')}>Editar cobrança da licença</Button>}
      {license && license.status !== 'cancelled' && <Button type="button" variant="outline" size="sm" onClick={() => begin('renew')}>Renovar licença</Button>}
    </div>}
    {draft && <>
      <div className="client-device-grid">
        <FinanceField label="Modalidade de cobrança"><select value={draft.mode} disabled={receiving}
          onChange={event => apply({ mode: event.target.value === 'exempt' ? 'exempt' : 'paid' })}>
          <option value="paid">Pago</option><option value="exempt">Isento</option>
        </select></FinanceField>
        <FinanceField label="Situação financeira"><select value={exempt ? 'exempt' : draft.status} disabled={exempt || receiving}
          onChange={event => apply({ status: event.target.value === 'paid' ? 'paid' : 'pending' })}>
          <option value="pending">A receber</option><option value="paid">Recebido</option><option value="exempt" disabled>Isento</option>
        </select></FinanceField>
        <FinanceField label={receiving ? 'Valor a receber (R$)' : 'Valor anual do aplicativo (R$)'}><Input inputMode="decimal" maxLength={15}
          value={exempt ? '' : draft.amount} disabled={exempt} readOnly={receiving} required={!exempt}
          onChange={event => apply({ amount: event.target.value })}/></FinanceField>
        <FinanceField label="Forma de pagamento"><select value={exempt ? '' : draft.paymentMethod} disabled={exempt} required={paid}
          onChange={event => apply({ paymentMethod: event.target.value })}>
          <option value="">Selecione</option>{Object.entries(paymentMethods).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
        </select></FinanceField>
        <FinanceField label="Data de ativação"><Input type="date" required readOnly={receiving} value={draft.activatedOn}
          min={draft.action === 'renew' ? license?.expiresOn : undefined} onChange={event => {
            const value = event.target.value;
            apply({ activatedOn: value, expiresOn: draft.expiresOn === licenseEnd(draft.activatedOn) || !draft.expiresOn ? licenseEnd(value) : draft.expiresOn,
              dueOn: draft.dueOn === draft.activatedOn || !draft.dueOn ? value : draft.dueOn });
          }}/></FinanceField>
        <FinanceField label="Vencimento da licença"><Input type="date" required readOnly={receiving} value={draft.expiresOn}
          onChange={event => apply({ expiresOn: event.target.value })}/></FinanceField>
        {!paid && <FinanceField label="Vencimento da cobrança"><Input type="date" required={!exempt} disabled={exempt}
          value={exempt ? '' : draft.dueOn} onChange={event => apply({ dueOn: event.target.value })}/></FinanceField>}
        {paid && <>
          <FinanceField label="Data do pagamento"><Input type="date" required max={today} value={draft.paidOn}
            onChange={event => apply({ paidOn: event.target.value })}/></FinanceField>
          <FinanceField label="Conta bancária ou caixa de destino"><select value={draft.accountId} required
            onChange={event => apply({ accountId: event.target.value })}>
            <option value="" disabled>Selecione uma conta ativa</option><AccountOptions accounts={accounts}/>
          </select></FinanceField>
        </>}
      </div>
      <div className="enterprise-finance-actions"><Button type="button" size="sm" variant="ghost" onClick={() => onChange()}>Descartar alteração da licença</Button></div>
    </>}
  </section>;
}
