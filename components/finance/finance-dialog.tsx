'use client';

import { type SyntheticEvent, useId, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  cashDate, financeSources, financialTypes, generalAccount, isFinancialType, ledgerCents, maxReceiptBytes, readCents, suggestedCategories,
  type ClassificationKind, type FinanceAccount, type FinanceClassification, type FinanceEntry, type FinanceSnapshot, type FinanceTitle, type FinancialType,
} from '@/lib/enterprise-finance';
import { paymentMethods } from '@/lib/subscription-billing';
import { appInvestmentCategory } from '@/lib/app-license';
import { centsMoney, dateLabel, FinanceField } from './finance-ui';
import type { FinanceScanSeed } from './finance-document-dialog';

type EditorMode<Mode extends string, Fields = object> = { [Key in Mode]: { mode: Key } & Fields }[Mode];
export type FinanceEditor =
  | EditorMode<'schedule' | 'postMovement' | 'revise', { entry?: FinanceEntry; type?: FinancialType; appInvestmentAmount?: string }>
  | EditorMode<'settle' | 'cancel', { title: FinanceTitle }>
  | EditorMode<'reverse' | 'reconcile' | 'attach' | 'reclassify', { entry: FinanceEntry }>
  | EditorMode<'transfer' | 'adjustBalance'>
  | { mode: 'account'; account?: FinanceAccount }
  | EditorMode<'archiveAccount' | 'restoreAccount' | 'deleteAccount', { account: FinanceAccount }>
  | { mode: 'classification'; kind: ClassificationKind; classification?: FinanceClassification }
  | { mode: 'linkAppExpense'; candidates: FinanceEntry[] };

export const classificationHeaders = { category: 'Categoria financeira', cost_center: 'Centro de custo', supplier: 'Fornecedor' };
const editorNames = {
  schedule: 'Cadastrar título', postMovement: 'Registrar movimentação', revise: 'Editar título', settle: 'Registrar baixa',
  cancel: 'Cancelar título', reverse: 'Estornar movimentação', reconcile: 'Conciliar movimentação', attach: 'Anexar comprovante',
  transfer: 'Transferir entre contas', adjustBalance: 'Ajustar saldo pelo extrato', account: 'Conta bancária ou caixa',
  archiveAccount: 'Arquivar conta', restoreAccount: 'Reativar conta', deleteAccount: 'Excluir conta definitivamente',
  classification: 'Manter classificação', reclassify: 'Editar classificação', linkAppExpense: 'Vincular lançamento existente',
};
const accountActionDescriptions = {
  archiveAccount: 'O total financeiro inclui o saldo desta conta. Você poderá consultar o extrato em Contas arquivadas.',
  restoreAccount: 'A conta voltará à lista ativa e poderá ser usada em novas movimentações.',
  deleteAccount: 'Esta ação apaga definitivamente o cadastro da conta.',
};

export function AccountOptions({ accounts, includeArchived = false }: { accounts: FinanceAccount[]; includeArchived?: boolean }) {
  const options = includeArchived ? accounts : accounts.filter(account => !account.archivedAt);
  return <>{[generalAccount, ...options].map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</>;
}

function Currency({ name, label, value, required = true, onChange }: {
  name: string; label: string; value?: string; required?: boolean; onChange?: (value: string) => void;
}) {
  return <FinanceField label={label}><Input name={name} inputMode="decimal" maxLength={15} defaultValue={value}
    required={required} onChange={event => onChange?.(event.target.value)} placeholder="0,00"/></FinanceField>;
}

function Day({ name, label, value, max, min }: { name: string; label: string; value: string; max?: string; min?: string }) {
  return <FinanceField label={label}><Input name={name} type="date" required defaultValue={value} max={max} min={min}/></FinanceField>;
}

function RecordFields({ data, model }: {
  data: FinanceSnapshot; model: Extract<FinanceEditor, { mode: 'schedule' | 'postMovement' | 'revise' | 'reclassify' }>;
}) {
  const item = model.entry;
  const panelInvestment = 'appInvestmentAmount' in model && model.appInvestmentAmount !== undefined;
  const classificationOnly = model.mode === 'reclassify';
  const movement = model.mode === 'postMovement' || (classificationOnly && item?.status === 'realized');
  const [type, setType] = useState(item && isFinancialType(item.type) ? item.type : ('type' in model && model.type) || 'expense');
  const [category, setCategory] = useState(String(item?.details?.categoryId ?? ''));
  const [schedule, setSchedule] = useState('single');
  const suggestions = useId();
  const typeOptions = Object.entries(financialTypes).filter(([key]) => {
    if (panelInvestment) return key === 'investment';
    if (movement) return true;
    if (model.mode === 'schedule' && model.type === 'income') return key === 'income';
    return key !== 'contribution' && key !== 'withdrawal' && !(model.mode === 'schedule' && model.type === 'expense' && key === 'income');
  });
  const canChooseSupplier = type !== 'income';
  const names = new Map(data.classifications.map(row => [row.id, row.name]));
  const categories = data.classifications.filter(row => row.kind === 'category' && row.financialType === type);
  return <>
    {!classificationOnly && <>
      <FinanceField label="Descrição"><Input name="description" required maxLength={260} defaultValue={item?.description}/></FinanceField>
      <FinanceField label="Tipo financeiro"><select name="type" value={type} onChange={event => {
        const value = event.target.value;
        if (isFinancialType(value)) { setType(value); setCategory(''); }
      }}>{typeOptions.map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></FinanceField>
      <Currency name="amount" label="Valor (R$)" value={item ? item.amount.toFixed(2) : 'appInvestmentAmount' in model ? model.appInvestmentAmount : undefined}/>
    </>}
    {!panelInvestment && <FinanceField label="Categoria cadastrada"><select name="categoryId" value={category} onChange={event => setCategory(event.target.value)}>
      <option value="">{classificationOnly ? 'Usar categoria original' : 'Informar categoria'}</option>
      {categories.map(row => <option key={row.id} value={row.id}>{row.parentId ? names.get(row.parentId) + ' / ' : ''}{row.name}</option>)}
    </select></FinanceField>}
    {panelInvestment && <FinanceField label="Categoria"><Input name="category" value={appInvestmentCategory} readOnly/></FinanceField>}
    {!panelInvestment && !category && !classificationOnly && <FinanceField label="Nome da categoria"><Input name="category" list={suggestions} required
      defaultValue={item?.category} maxLength={100}/>
      <datalist id={suggestions}>{suggestedCategories[type].map(name => <option key={name} value={name}>{name}</option>)}</datalist>
    </FinanceField>}
    <FinanceField label="Centro de custo"><select name="costCenterId" defaultValue={item?.details?.costCenterId ?? ''}>
      <option value="">Sem centro de custo</option>{data.classifications.filter(row => row.kind === 'cost_center').map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></FinanceField>
    {!classificationOnly && type === 'income' && <FinanceField label="Cliente"><select name="clientId" defaultValue={item?.clientId ?? ''}>
      <option value="">Sem vínculo</option>{data.clients.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></FinanceField>}
    {canChooseSupplier && <FinanceField label="Fornecedor"><select name="supplierId" defaultValue={item?.details?.supplierId ?? ''}>
      <option value="">Sem vínculo</option>{data.classifications.filter(row => row.kind === 'supplier').map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></FinanceField>}
    {!classificationOnly && <>
      <Day name="issueDate" label="Emissão" value={item?.details?.issueDate ?? data.today}/>
      <Day name="competenceDate" label="Competência" value={item?.details?.competenceDate ?? data.today}/>
      <Day name="transactionDate" label={movement ? 'Data da movimentação' : 'Vencimento'} value={item?.transactionDate ?? data.today}
        max={movement ? data.today : undefined}/>
      {movement && <FinanceField label="Conta de caixa"><select name="accountId"><AccountOptions accounts={data.accounts}/></select></FinanceField>}
      {model.mode === 'schedule' && <>
        <FinanceField label="Programação"><select name="schedule" value={schedule} onChange={event => setSchedule(event.target.value)}>
          <option value="single">Ocorrência única</option><option value="installments">Parcelar o valor total</option><option value="recurring">Repetir o valor por ocorrência</option>
        </select></FinanceField>
        {schedule !== 'single' && <>
          <FinanceField label={schedule === 'installments' ? 'Quantidade de parcelas' : 'Quantidade de ocorrências'}><Input name="count" type="number" min={2} max={60} defaultValue={2} required/></FinanceField>
          <FinanceField label="Intervalo em meses"><Input name="interval" type="number" min={1} max={12} defaultValue={1} required/></FinanceField>
        </>}
      </>}
    </>}
  </>;
}

function SettlementFields({ title, data }: { title: FinanceTitle; data: FinanceSnapshot }) {
  const [amounts, setAmounts] = useState([title.openCents, 0, 0, 0]);
  const [principal, interest, penalty, discount] = amounts;
  const update = (index: number, amount: string) => setAmounts(current => current.map((cents, position) =>
    position === index ? readCents(amount) ?? 0 : cents));
  return <>
    <p className="finance-form-full">Saldo em aberto <strong>{centsMoney(title.openCents)}</strong></p>
    <Currency name="principal" label="Principal da baixa (R$)" value={(title.openCents / 100).toFixed(2)} onChange={value => update(0, value)}/>
    <Currency name="interest" label="Juros (R$)" value="0,00" required={false} onChange={value => update(1, value)}/>
    <Currency name="penalty" label="Multa (R$)" value="0,00" required={false} onChange={value => update(2, value)}/>
    <Currency name="discount" label="Desconto (R$)" value="0,00" required={false} onChange={value => update(3, value)}/>
    <Day name="transactionDate" label="Data da baixa" value={data.today} max={data.today} min={title.entry?.details?.issueDate ?? undefined}/>
    <FinanceField label="Conta de caixa"><select name="accountId"><AccountOptions accounts={data.accounts}/></select></FinanceField>
    {title.entry?.source === financeSources.appLicense && <FinanceField label="Forma de pagamento"><select name="paymentMethod" required>
      <option value="">Selecione</option>{Object.entries(paymentMethods).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></FinanceField>}
    <p className="finance-form-full">Valor líquido em caixa <strong aria-live="polite">{centsMoney(principal + interest + penalty - discount)}</strong></p>
  </>;
}

function ClassificationFields({ model, data }: {
  model: Extract<FinanceEditor, { mode: 'classification' }>; data: FinanceSnapshot;
}) {
  const [type, setType] = useState('expense');
  return <>
    <FinanceField label="Nome"><Input name="name" required maxLength={100} defaultValue={model.classification?.name}/></FinanceField>
    {model.kind === 'category' && !model.classification && <>
      <FinanceField label="Tipo financeiro"><select name="type" value={type} onChange={event => setType(event.target.value)}>
        {Object.entries(financialTypes).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select></FinanceField>
      <FinanceField label="Categoria superior"><select key={type} name="parentId"><option value="">Categoria principal</option>
        {data.classifications.filter(row => row.kind === 'category' && row.financialType === type).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></FinanceField>
    </>}
    <FinanceField label={model.kind === 'supplier' ? 'Documento ou contato (opcional)' : 'Descrição (opcional)'}>
      <Input name="reference" maxLength={191} defaultValue={model.classification?.reference}/>
    </FinanceField>
  </>;
}

async function readReceipt(file: File) {
  if (!file.size || file.size > maxReceiptBytes) throw new Error('Selecione um comprovante de até 1,5 MB.');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result.split(',')[1]);
      else reject(new Error('Não foi possível ler o comprovante.'));
    };
    reader.onerror = () => reject(new Error('Não foi possível ler o comprovante.'));
    reader.readAsDataURL(file);
  });
}

export function FinanceDialog({ model, data, open = true, onClose, onSaved, onScan }: {
  model: FinanceEditor; data: FinanceSnapshot; open?: boolean; onClose: () => void; onSaved: () => void;
  onScan?: (value: FinanceScanSeed) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const request = useRef({ fingerprint: '', id: '' });
  const { mode } = model;
  const item = 'entry' in model ? model.entry : 'title' in model ? model.title.entry : null;
  const undo = mode === 'reconcile' && Boolean(model.entry.details?.reconciledOn);
  const header = mode === 'classification' ? classificationHeaders[model.kind] : undo ? 'Reabrir conciliação' : editorNames[mode];
  const accountAction = 'account' in model && model.mode !== 'account' ? model : null;
  const submitLabel = accountAction ? header : mode === 'cancel' ? 'Confirmar cancelamento' : 'Salvar operação';
  const date = item ? cashDate(item) : data.today;
  const canScan = onScan && (mode === 'schedule' || mode === 'postMovement' || mode === 'settle' || mode === 'attach');

  function scan(form: HTMLFormElement | null) {
    if (!form || !onScan || !canScan) return;
    const values = new FormData(form);
    const read = (name: string) => {
      const value = values.get(name);
      return typeof value === 'string' ? value : '';
    };
    const value = read('type');
    const direction = value === 'income' || value === 'expense' || value === 'investment' || value === 'cost' ? value : undefined;
    const authoredDate = (name: string) => read(name) !== data.today ? read(name) : '';
    onScan({
      mode: mode === 'attach' ? 'link' : mode, targetId: item?.id,
      fields: {
        direction, description: read('description'), total: read('amount'), issueDate: authoredDate('issueDate'),
        dueDate: mode === 'schedule' ? authoredDate('transactionDate') : '',
        movementDate: mode === 'postMovement' || mode === 'settle' ? authoredDate('transactionDate') : '',
      },
      options: {
        category: read('category'), categoryId: read('categoryId'), costCenterId: read('costCenterId'), supplierId: read('supplierId'),
        clientId: read('clientId'), accountId: read('accountId'), competenceDate: authoredDate('competenceDate'),
      },
    });
  }

  const save = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const form = new FormData(event.currentTarget);
      const body: Record<string, unknown> = { ...Object.fromEntries(form), action: mode };
      if (item) body.id = item.id;
      if ('account' in model) body.id = model.account?.id;
      if (mode === 'classification') { body.id = model.classification?.id; body.kind = model.kind; }
      if (mode === 'reconcile') body.undo = undo;
      if (mode === 'attach') {
        const file = form.get('file');
        if (!(file instanceof File)) throw new Error('Selecione um comprovante.');
        delete body.file;
        body.name = file.name;
        body.bytes = await readReceipt(file);
      }
      const fingerprint = JSON.stringify(body);
      if (request.current.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
      const response = await fetch('/api/finance/enterprise', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, requestId: request.current.id }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || 'Não foi possível salvar. Tente novamente.');
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Não foi possível salvar.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return <Dialog open={open} onOpenChange={shown => { if (!shown && !pending.current) onClose(); }}>
    <DialogContent className="app-dialog enterprise-finance-dialog">
      <DialogHeader><DialogTitle>{header}</DialogTitle><DialogDescription>{accountAction?.account.name ?? item?.description ?? data.organizationName}</DialogDescription></DialogHeader>
      <form onSubmit={save}>
        {canScan && <div className="enterprise-finance-actions">
          <Button variant="outline" type="button" disabled={busy} onClick={event => scan(event.currentTarget.form)}><Camera/>Digitalizar documento</Button>
        </div>}
        <fieldset className="enterprise-finance-form" disabled={busy}>
          {(mode === 'schedule' || mode === 'postMovement' || mode === 'revise' || mode === 'reclassify') && <RecordFields data={data} model={model}/>}
          {mode === 'settle' && <SettlementFields title={model.title} data={data}/>}
          {mode === 'linkAppExpense' && <>
            <FinanceField label="Lançamento realizado"><select name="id" required defaultValue="">
              <option value="">Selecione</option>{model.candidates.map(row => <option key={row.id} value={row.id}>
                {dateLabel(cashDate(row))} · {centsMoney(ledgerCents(row.amount))} · {row.description}
              </option>)}
            </select></FinanceField>
            <FinanceField label="Finalidade"><select name="purpose" defaultValue="investment">
              <option value="investment">Investimento no painel</option><option value="cost">Custo associado</option>
            </select></FinanceField>
          </>}
          {(mode === 'reverse' || mode === 'cancel' || mode === 'adjustBalance') && <FinanceField label="Motivo">
            <Textarea name="reason" required maxLength={250} rows={2}/>
          </FinanceField>}
          {mode === 'reverse' && <Day name="transactionDate" label="Data do estorno" value={data.today} min={date} max={data.today}/>}
          {mode === 'reconcile' && <>
            {!undo && <Day name="transactionDate" label="Data do extrato" value={data.today} min={date} max={data.today}/>}
            <FinanceField label={undo ? 'Motivo da reabertura' : 'Referência do extrato'}><Input name="reference" required maxLength={191}/></FinanceField>
          </>}
          {mode === 'attach' && <FinanceField label="Comprovante (PDF, PNG ou JPEG, até 1,5 MB)"><Input type="file" name="file"
            accept=".pdf,.png,.jpg,.jpeg" required/></FinanceField>}
          {(mode === 'transfer' || mode === 'adjustBalance') && <>
            <FinanceField label={mode === 'transfer' ? 'Conta de origem' : 'Conta no extrato'}><select name={mode === 'transfer' ? 'fromAccountId' : 'accountId'}>
              <AccountOptions accounts={data.accounts}/>
            </select></FinanceField>
            {mode === 'transfer' && <>
              <FinanceField label="Conta de destino"><select name="toAccountId" defaultValue={data.accounts.find(account => !account.archivedAt)?.id ?? 0}><AccountOptions accounts={data.accounts}/></select></FinanceField>
              <FinanceField label="Descrição"><Input name="description" required maxLength={260} defaultValue="Transferência interna"/></FinanceField>
            </>}
            <Currency name="amount" label={mode === 'transfer' ? 'Valor (R$)' : 'Saldo no extrato (R$)'}/>
            <Day name="transactionDate" label={mode === 'transfer' ? 'Data da transferência' : 'Data do ajuste'} value={data.today} max={data.today}/>
          </>}
          {mode === 'account' && <>
            <FinanceField label="Nome da conta"><Input name="name" required maxLength={100} defaultValue={model.account?.name}/></FinanceField>
            <FinanceField label="Tipo de conta"><select name="kind" defaultValue={model.account?.kind ?? 'bank'}><option value="bank">Conta bancária</option><option value="cash">Caixa</option></select></FinanceField>
            {!model.account && <>
              <Currency name="amount" label="Saldo inicial (R$)" value="0,00" required={false}/>
              <Day name="transactionDate" label="Data do saldo inicial" value={data.today} max={data.today}/>
            </>}
          </>}
          {accountAction && <p className="finance-form-full">{accountActionDescriptions[accountAction.mode]}</p>}
          {mode === 'classification' && <ClassificationFields model={model} data={data}/>}
        </fieldset>
        {error && <p className="finance-error" role="alert">{error}</p>}
        <div className="enterprise-finance-actions">
          <Button variant="outline" type="button" onClick={onClose} disabled={busy}>Voltar</Button>
          <Button variant={mode === 'cancel' || mode === 'deleteAccount' ? 'destructive' : 'default'} type="submit" disabled={busy}>
            {busy ? 'Salvando…' : submitLabel}
          </Button>
        </div>
        {mode === 'revise' && item && <p className="finance-muted">Vencimento anterior {dateLabel(item.transactionDate)} · {centsMoney(ledgerCents(item.amount))}</p>}
      </form>
    </DialogContent>
  </Dialog>;
}
