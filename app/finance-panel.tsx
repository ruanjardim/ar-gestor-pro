'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { ArrowLeftRight, Camera, ChevronRight, Download, Landmark, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OperationalTable, compareTableText } from '@/components/operational-table';
import { AccountOptions, FinanceDialog, type FinanceEditor } from '@/components/finance/finance-dialog';
import type { FinanceScanSeed } from '@/components/finance/finance-document-dialog';
import { BusinessIntelligence, FinanceChart, FinanceComparisonChart } from '@/components/finance/finance-charts';
import { AppLicenseRecovery } from '@/components/finance/app-license-recovery';
import {
  centsMoney, dateLabel, displayType, downloadFinanceCsv, EmptyFinance, FinanceCard, FinanceField, lineExport,
  monthLabel, MovementsTable, percentLabel, titleExport, TitlesTable, TitleStatus,
} from '@/components/finance/finance-ui';
import { addDaysToDateKey, saoPauloDateKey } from '@/lib/business-date';
import {
  accountsBalances, cashProjection, executiveFinance, financeCategory, financeClassificationOptions, financeFilters, financePeriod, preparedFinance,
  type PreparedFinance,
} from '@/lib/finance-analytics';
import {
  accountOf, cashDate, financeSections, financeSources, financialResult, generalAccount, inWindow, isFinancialType,
  isReceivable, ledgerCents, type ClassificationKind, type FinanceAccount, type FinanceEntry, type FinanceLine, type FinanceRegime,
  type FinanceSection, type FinanceSnapshot, type FinanceTitle,
} from '@/lib/enterprise-finance';
import type { FinanceScope } from '@/lib/finance-comparison';

type Section = FinanceSection | 'bi';
type Detail = { entry: FinanceEntry; title?: FinanceTitle };
type ModelProps = { data: FinanceSnapshot; model: PreparedFinance; accounts: FinanceAccount[] };
const FinanceDocumentDialog = dynamic(() => import('@/components/finance/finance-document-dialog'), { ssr: false });
const FinanceReceiptDialog = dynamic(() => import('@/components/finance/finance-receipt-dialog'), { ssr: false });
const FiscalCatalog = dynamic(() => import('@/components/finance/fiscal-catalog'), { ssr: false });
const sectionHeading = (section: Section) => section === 'bi' ? 'Inteligência de Negócios' : financeSections[section];
const initialPeriod = (scope: FinanceScope, today: string) => scope === 'day' ? today : today.slice(0, scope === 'month' ? 7 : 4);
const actionLabels: Record<string, string> = {
  schedule: 'Cadastro de título', revise: 'Edição do título', postMovement: 'Registro da movimentação',
  settle: 'Baixa', cancel: 'Cancelamento', reverse: 'Estorno', transfer: 'Transferência',
  archiveAccount: 'Arquivamento de conta', restoreAccount: 'Reativação de conta', deleteAccount: 'Exclusão de conta',
  reconcile: 'Conciliação', attach: 'Comprovante anexado', reclassify: 'Reclassificação',
  adjustBalance: 'Ajuste de saldo', account: 'Cadastro de conta',
  appLicense: 'Cobrança de aplicativo', linkAppExpense: 'Vínculo com a operação de aplicativos',
  document_schedule: 'Conta agendada por digitalização', document_postMovement: 'Movimentação registrada por digitalização',
  document_settle: 'Baixa com comprovante digitalizado', document_link: 'Documento digitalizado vinculado',
  document_replace: 'Arquivo do comprovante substituído', document_delete: 'Arquivo do comprovante excluído',
  document_archive: 'Documento arquivado', document_pending: 'Digitalização pendente de revisão',
  document_edit: 'Dados fiscais revisados', document_linkPayment: 'Comprovante vinculado a pagamento',
};

function LedgerDetail({ data, model, detail, onClose, edit, onOpen, onScan, onReceipt }: {
  data: FinanceSnapshot; model: PreparedFinance; detail: Detail;
  onClose: () => void; edit?: (value: FinanceEditor) => void; onOpen: (entry: FinanceEntry) => void;
  onScan?: (value: FinanceScanSeed) => void; onReceipt?: (id: number) => void;
}) {
  const { entry, title } = detail;
  const related = data.entries.filter(item => item.details?.obligationId === entry.id || item.details?.reversesId === entry.id);
  const relatedIds = new Set([entry.id, ...related.map(item => item.id)]);
  const operationIds = new Set([entry.details?.operationId, ...related.map(item => item.details?.operationId)]);
  const history = data.history.filter(item => operationIds.has(item.id) || (item.target && relatedIds.has(item.target)));
  const files = data.receipts.filter(item => item.transactionId === entry.id);
  const account = [generalAccount, ...data.accounts].find(item => item.id === accountOf(entry));
  const reversed = related.some(item => item.details?.reversesId === entry.id);
  const canReverse = !entry.protected && !reversed && !title && !entry.details?.reversesId && entry.source !== financeSources.adjustment;
  const attributes = [
    ['Valor registrado', centsMoney(ledgerCents(entry.amount))],
    ['Natureza', displayType(entry.type)],
    ['Categoria', financeCategory(entry, model.names)],
    ['Centro de custo', model.names.get(entry.details?.costCenterId ?? 0) ?? '—'],
    ['Fornecedor', model.names.get(entry.details?.supplierId ?? 0) ?? '—'],
    ['Emissão', dateLabel(entry.details?.issueDate)],
    ['Competência', dateLabel(entry.details?.competenceDate)],
    [title ? 'Vencimento' : 'Data efetiva', dateLabel(cashDate(entry))],
    [title ? 'Saldo em aberto' : 'Conta de caixa', title ? centsMoney(title.openCents) : account?.name ?? '—'],
    ['Registrado por', entry.createdByName ?? '—'],
  ];
  if (entry.details?.obligationId) attributes.push(
    ['Principal aplicado', centsMoney(entry.details.principalCents)], ['Juros', centsMoney(entry.details.interestCents)],
    ['Multa', centsMoney(entry.details.penaltyCents)], ['Desconto', centsMoney(entry.details.discountCents)],
  );
  if (entry.details?.reconciledOn) attributes.push(
    ['Conciliado em', dateLabel(entry.details.reconciledOn)], ['Referência do extrato', entry.details.reconciliationReference ?? '—'],
  );
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="app-dialog enterprise-finance-dialog">
      <DialogHeader><DialogTitle>{entry.description}</DialogTitle><DialogDescription>Registro #{entry.id}</DialogDescription></DialogHeader>
      {title && <TitleStatus row={title}/>}
      {reversed && !title && <p className="finance-muted">Movimentação estornada. Veja o lançamento de estorno no histórico.</p>}
      <dl className="finance-detail-grid">{attributes.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {edit && <div className="enterprise-finance-actions">
        {title && title.openCents > 0 && !entry.protected && <>
          <Button onClick={() => edit({ mode: 'settle', title })}>Registrar baixa</Button>
          {title.openCents === title.cents && <>
            {!related.length && entry.source !== financeSources.appLicense && <Button variant="outline" onClick={() => edit({ mode: 'revise', entry })}>Editar título</Button>}
            <Button variant="outline" onClick={() => edit({ mode: 'cancel', title })}>Cancelar título</Button>
          </>}
        </>}
        {!title && <Button variant="outline" onClick={() => edit({ mode: 'reconcile', entry })}>
          {entry.details?.reconciledOn ? 'Reabrir conciliação' : 'Conciliar'}
        </Button>}
        {canReverse && <Button variant="outline" onClick={() => edit({ mode: 'reverse', entry })}>Estornar</Button>}
        {isFinancialType(entry.type) && entry.source !== financeSources.adjustment && !entry.details?.obligationId && !entry.details?.reversesId
          && <Button variant="outline" onClick={() => edit({ mode: 'reclassify', entry })}>Editar classificação</Button>}
        <Button variant="outline" onClick={() => edit({ mode: 'attach', entry })}>Anexar comprovante</Button>
        {onScan && <Button variant="outline" onClick={() => onScan({ mode: 'link', targetId: entry.id })}><Camera/>Digitalizar documento</Button>}
      </div>}
      <section>
        <h3>Comprovantes</h3>
        {files.length ? <ul className="finance-history">{files.map(file => <li key={file.id}>
          {onReceipt ? <Button variant="ghost" className="finance-receipt-link" onClick={() => onReceipt(file.id)}>{file.name}</Button>
            : <a href={'/api/finance/enterprise?receipt=' + file.id}>{file.name}</a>}
        </li>)}</ul> : <p className="finance-muted">Nenhum comprovante anexado.</p>}
      </section>
      <section>
        <h3>Histórico de operações</h3>
        {related.length > 0 && <ul className="finance-history">{related.map(item => <li key={item.id}>
          <Button size="sm" variant="ghost" onClick={() => onOpen(item)}>
            {dateLabel(cashDate(item))} · {item.details?.reversesId ? 'Estorno' : 'Baixa'} · {centsMoney(ledgerCents(item.amount))}
          </Button>
        </li>)}</ul>}
        {history.length ? <ul className="finance-history">{history.map(item => <li key={item.id}>
          <strong>{actionLabels[item.action] ?? item.action}</strong>
          <span>{' · ' + new Date(item.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}{item.actor ? ' · ' + item.actor : ''}</span>
          {item.detail && <small>{item.detail}</small>}
        </li>)}</ul> : <p className="finance-muted">Nenhum evento adicional registrado para este item.</p>}
      </section>
    </DialogContent>
  </Dialog>;
}

function Executive({ data, model, accounts, bounds, onTitle, onLine }: ModelProps & {
  bounds: ReturnType<typeof financePeriod>; onTitle: (title: FinanceTitle) => void; onLine: (line: FinanceLine) => void;
}) {
  const report = executiveFinance(model, bounds, data.today);
  const [active, setActive] = useState('');
  const drilldown = useRef<HTMLHeadingElement>(null);
  const amount = (rows: FinanceTitle[]) => rows.reduce((sum, row) => sum + row.openCents, 0);
  const overdueReceivables = report.receivables.filter(row => row.overdue);
  const receivable = amount(report.receivables);
  const metrics: Array<{
    id: string; label: string; value: string; caption: string; tone: string; titles?: FinanceTitle[]; lines?: FinanceLine[];
  }> = [
    { id: 'balance', label: 'Saldo disponível', value: centsMoney(report.balance), caption: 'Todas as contas até hoje', tone: 'brand', lines: report.realized },
    { id: 'income', label: 'Receitas realizadas', value: centsMoney(report.result.income), caption: 'No período', tone: 'success', lines: report.selected.filter(line => line.type === 'income') },
    { id: 'expense', label: 'Despesas realizadas', value: centsMoney(report.result.cost + report.result.expense), caption: 'Custos e despesas do período', tone: 'danger', lines: report.selected.filter(line => line.type === 'expense' || line.type === 'cost') },
    { id: 'result', label: 'Resultado do período', value: centsMoney(report.result.result), caption: 'Resultado operacional', tone: report.result.result < 0 ? 'danger' : 'success',
      lines: report.selected.filter(line => ['income', 'cost', 'expense'].includes(line.type)) },
    { id: 'payable', label: 'Contas a pagar', value: centsMoney(amount(report.payables)), caption: 'Saldo em aberto', tone: 'neutral', titles: report.payables },
    { id: 'receivable', label: 'Contas a receber', value: centsMoney(receivable), caption: 'Saldo em aberto', tone: 'brand', titles: report.receivables },
    { id: 'overdue', label: 'Valores vencidos', value: centsMoney(amount(report.overdue)), caption: 'A pagar e a receber', tone: 'danger', titles: report.overdue },
    { id: 'delinquency', label: 'Inadimplência', value: receivable ? percentLabel(amount(overdueReceivables) / receivable) : '—',
      caption: 'Vencidos sobre o total a receber', tone: 'warning', titles: overdueReceivables },
    { id: 'projected', label: 'Saldo projetado', value: bounds.next > data.today ? centsMoney(report.projectedValue) : '—',
      caption: 'Até ' + dateLabel(addDaysToDateKey(bounds.next, -1)), tone: 'brand', titles: report.projected,
      lines: bounds.next > data.today ? report.realized : undefined },
    { id: 'margin', label: 'Margem operacional', value: report.result.margin === null ? '—' : percentLabel(report.result.margin),
      caption: 'Resultado sobre receitas realizadas', tone: 'neutral', lines: report.selected.filter(line => ['income', 'cost', 'expense'].includes(line.type)) },
  ];
  const selected = metrics.find(metric => metric.id === active);
  const comparison = report.comparison;
  return <>
    <div className="enterprise-finance-indicators">{metrics.map(metric => <button key={metric.id} type="button"
      className={'enterprise-finance-indicator finance-tone-' + metric.tone} aria-pressed={active === metric.id}
      aria-controls="finance-indicator-details" onClick={() => {
        setActive(metric.id);
        requestAnimationFrame(() => drilldown.current?.focus());
      }}>
      <span>{metric.label}</span><strong>{metric.value}</strong><small>{metric.caption}</small><ChevronRight aria-hidden="true"/>
    </button>)}</div>
    {selected && <section id="finance-indicator-details" className="finance-indicator-details">
      <h2 ref={drilldown} tabIndex={-1}>{selected.label} · lançamentos</h2>
      {selected.titles && <FinanceCard title={selected.id === 'projected' ? 'Títulos previstos até o fim do período' : 'Títulos'}>
        <TitlesTable rows={selected.titles} names={model.names} onOpen={onTitle}/>
      </FinanceCard>}
      {selected.lines && <FinanceCard title={selected.id === 'projected' ? 'Movimentações do saldo disponível' : 'Movimentações'}>
        <MovementsTable rows={selected.lines} accounts={accounts} names={model.names} onOpen={onLine}/>
      </FinanceCard>}
    </section>}
    {comparison ? <FinanceComparisonChart current={comparison.current} previous={comparison.previous}
      description={'Selecionado ' + dateLabel(comparison.currentStart) + ' a ' + dateLabel(addDaysToDateKey(comparison.currentEnd, -1))
        + (comparison.partial ? ' (parcial)' : '') + ' · Anterior ' + dateLabel(comparison.previousStart) + ' a ' + dateLabel(addDaysToDateKey(comparison.previousEnd, -1))}/>
      : <FinanceCard title="Movimentação realizada por período"><EmptyFinance>A comparação aparece quando há lançamentos nos dois períodos equivalentes.</EmptyFinance></FinanceCard>}
  </>;
}

function ClassificationFilters({ options, category, center, setCategory, setCenter }: {
  options: ReturnType<typeof financeClassificationOptions>;
  category: string; center: string; setCategory: (value: string) => void; setCenter: (value: string) => void;
}) {
  return <>
    <FinanceField label="Categoria"><select value={category} onChange={event => setCategory(event.target.value)}>
      <option value="">Todas</option>
      {options.categories.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></FinanceField>
    <FinanceField label="Centro de custo"><select value={center} onChange={event => setCenter(event.target.value)}>
      <option value="">Todos</option>{options.centers.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></FinanceField>
  </>;
}

function TitlesSection({ data, model, payable, onOpen }: ModelProps & { payable: boolean; onOpen: (row: FinanceTitle) => void }) {
  const [status, setStatus] = useState('open');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [category, setCategory] = useState('');
  const [center, setCenter] = useState('');
  const scope = model.titles.filter(row => isReceivable(row) !== payable
    && (!from || row.dueDate >= from) && (!until || row.dueDate <= until)
    && (status === 'all' || (status === 'open' ? row.openCents > 0 : status === 'overdue' ? row.overdue : row.status === status)));
  const options = financeClassificationOptions(data, scope);
  const selectedCategory = options.categories.some(option => option.value === category) ? category : '';
  const selectedCenter = options.centers.some(option => option.value === center) ? center : '';
  const matches = financeFilters(data, selectedCategory, selectedCenter);
  const rows = scope.filter(row => matches(row.entry));
  return <FinanceCard title={payable ? 'Obrigações e pagamentos' : 'Recebíveis e mensalidades'}>
    <div className="enterprise-finance-filters">
      <FinanceField label="Situação"><select value={status} onChange={event => setStatus(event.target.value)}>
        <option value="open">Em aberto</option><option value="all">Todas</option><option value="pending">Pendentes</option>
        <option value="partial">Parciais</option><option value="overdue">Vencidos</option><option value="settled">Liquidados</option><option value="cancelled">Cancelados</option>
      </select></FinanceField>
      <FinanceField label={payable ? 'Vencimento a partir de' : 'Data a partir de'}><Input type="date" value={from} onChange={event => setFrom(event.target.value)}/></FinanceField>
      <FinanceField label={payable ? 'Vencimento até' : 'Data até'}><Input type="date" value={until} min={from || undefined} onChange={event => setUntil(event.target.value)}/></FinanceField>
      <ClassificationFilters options={options} category={selectedCategory} center={selectedCenter} setCategory={setCategory} setCenter={setCenter}/>
    </div>
    <TitlesTable rows={rows} names={model.names} onOpen={onOpen}/>
  </FinanceCard>;
}

function MovementsSection({ data, model, accounts, bounds, reconciliation, onOpen }: ModelProps & {
  bounds: ReturnType<typeof financePeriod>; reconciliation: boolean; onOpen: (row: FinanceLine) => void;
}) {
  const [account, setAccount] = useState('');
  const [status, setStatus] = useState(reconciliation ? 'pending' : 'all');
  const rows = model.cash.filter(line => inWindow(line.date, bounds.start, bounds.next)
    && (!account || String(accountOf(line.entry)) === account)
    && (status === 'all' || Boolean(line.entry.details?.reconciledOn) === (status === 'reconciled')));
  return <FinanceCard title={reconciliation ? 'Movimentações do extrato' : 'Livro financeiro'}>
    <div className="enterprise-finance-filters">
      <FinanceField label="Conta"><select value={account} onChange={event => setAccount(event.target.value)}>
        <option value="">Todas</option><AccountOptions accounts={data.accounts} includeArchived/>
      </select></FinanceField>
      {reconciliation && <FinanceField label="Conciliação"><select value={status} onChange={event => setStatus(event.target.value)}>
        <option value="pending">Pendentes</option><option value="reconciled">Conciliadas</option><option value="all">Todas</option>
      </select></FinanceField>}
    </div>
    <MovementsTable rows={rows} accounts={accounts} names={model.names} onOpen={onOpen} reconciliation={reconciliation}/>
  </FinanceCard>;
}

function CashFlow({ data, model, bounds }: ModelProps & { bounds: ReturnType<typeof financePeriod> }) {
  const rows = cashProjection(model.cash, model.titles, bounds.start, bounds.next, data.today);
  const chartRows = rows.map(row => ({ ...row, name: bounds.scope === 'day' ? dateLabel(row.start) : monthLabel(row.start) }));
  return <>
    <FinanceChart title="Caixa realizado e projetado" description="A projeção inclui títulos em aberto. Valores vencidos entram na data de hoje."
      data={model.cash.some(line => line.date < bounds.next) || rows.some(row => row.expectedPayments || row.expectedReceipts) ? chartRows : []}
      variant="line" series={[{ key: 'balance', label: 'Saldo realizado', color: 'var(--chart-primary)' },
        { key: 'expectedBalance', label: 'Saldo projetado', color: 'var(--indicator-success)' }]}/>
    <FinanceCard title="Entradas e saídas" description="Valores consolidados por período.">
      <Table className="responsive-table enterprise-finance-table">
        <TableHeader><TableRow>{['Período', 'Entradas realizadas', 'Saídas realizadas', 'Entradas previstas', 'Saídas previstas', 'Saldo projetado']
          .map(label => <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{chartRows.map(row => <TableRow key={row.name}>
          <TableCell data-label="Período">{row.name}</TableCell>
          <TableCell data-label="Entradas realizadas">{centsMoney(row.receipts)}</TableCell>
          <TableCell data-label="Saídas realizadas">{centsMoney(row.payments)}</TableCell>
          <TableCell data-label="Entradas previstas">{centsMoney(row.expectedReceipts)}</TableCell>
          <TableCell data-label="Saídas previstas">{centsMoney(row.expectedPayments)}</TableCell>
          <TableCell data-label="Saldo projetado">{row.expectedBalance === null ? '—' : centsMoney(row.expectedBalance)}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </FinanceCard>
  </>;
}

function AccountRegister({ data, model, accounts, edit, onLine }: ModelProps & {
  edit: (value: FinanceEditor) => void; onLine: (line: FinanceLine) => void;
}) {
  const [account, setAccount] = useState<number | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const balances = accountsBalances(model.cash, data.today);
  const accountsWithMovements = new Set(data.entries.map(accountOf));
  const visible = accounts.filter(item => Boolean(item.archivedAt) === showArchived);
  const selected = visible.find(item => item.id === account);
  const deletionHelp = 'Contas sem movimentações podem ser excluídas definitivamente.';
  const description = showArchived ? deletionHelp
    : 'Posição em ' + dateLabel(data.today) + '. Os lançamentos anteriores à gestão por contas aparecem no Caixa geral. ' + deletionHelp;
  return <>
    <FinanceCard title={showArchived ? 'Contas arquivadas' : 'Saldos por conta'} description={description}>
      {(showArchived || accounts.some(item => item.archivedAt)) && <div className="enterprise-finance-actions">
        <Button size="sm" variant="outline" aria-pressed={showArchived} onClick={() => {
          setShowArchived(value => !value);
          setAccount(null);
        }}>Contas arquivadas</Button>
      </div>}
      {visible.length ? <Table className="responsive-table enterprise-finance-table"><TableHeader><TableRow>
        <TableHead>Conta</TableHead><TableHead>Tipo</TableHead><TableHead>Saldo</TableHead><TableHead>Ações</TableHead>
      </TableRow></TableHeader><TableBody>{visible.map(item => <TableRow key={item.id}>
        <TableCell data-label="Conta"><strong>{item.name}</strong></TableCell>
        <TableCell data-label="Tipo">{item.kind === 'bank' ? 'Conta bancária' : 'Caixa'}</TableCell>
        <TableCell data-label="Saldo" className="finance-value">{centsMoney(balances.get(item.id) ?? 0)}</TableCell>
        <TableCell data-label="Ações"><div className="enterprise-finance-actions">
          <Button size="sm" variant="outline" aria-pressed={account === item.id} onClick={() => setAccount(item.id)}>Ver extrato</Button>
          {item.id !== 0 && <>
            {!item.archivedAt && <Button size="sm" variant="ghost" onClick={() => edit({ mode: 'account', account: item })}>Editar</Button>}
            <Button size="sm" variant="ghost" onClick={() => edit({ mode: item.archivedAt ? 'restoreAccount' : 'archiveAccount', account: item })}>
              {item.archivedAt ? 'Reativar' : 'Arquivar'}
            </Button>
            {!accountsWithMovements.has(item.id) && <Button size="sm" variant="ghost"
              onClick={() => edit({ mode: 'deleteAccount', account: item })}>Excluir definitivamente</Button>}
          </>}
        </div></TableCell>
      </TableRow>)}</TableBody></Table> : <EmptyFinance>Nenhuma conta arquivada.</EmptyFinance>}
    </FinanceCard>
    {selected && <FinanceCard title={'Extrato · ' + selected.name}>
      <MovementsTable rows={model.cash.filter(line => accountOf(line.entry) === selected.id)} accounts={accounts} names={model.names} onOpen={onLine}/>
    </FinanceCard>}
  </>;
}

const catalogKinds = { suppliers: 'supplier', categories: 'category', centers: 'cost_center' } as const;
function Catalog({ data, model, kind, edit }: ModelProps & { kind: ClassificationKind; edit: (value: FinanceEditor) => void }) {
  const rows = data.classifications.filter(item => item.kind === kind);
  return <FinanceCard title="Registros da empresa">
    <OperationalTable rows={rows} ordering={[{ key: 'name', label: 'Nome (A–Z)', compare: (a, b) => compareTableText(a.name, b.name) }]}
      searchText={item => [item.name, item.reference].join(' ')} searchLabel="Buscar no cadastro financeiro">
      {visible => visible.length ? <Table className="responsive-table enterprise-finance-table"><TableHeader><TableRow>
        <TableHead>Nome</TableHead>{kind === 'category' && <><TableHead>Tipo</TableHead><TableHead>Categoria superior</TableHead></>}
        <TableHead>Referência</TableHead><TableHead>Ações</TableHead>
      </TableRow></TableHeader><TableBody>{visible.map(item => <TableRow key={item.id}>
        <TableCell data-label="Nome"><strong>{item.name}</strong></TableCell>
        {kind === 'category' && <>
          <TableCell data-label="Tipo">{displayType(item.financialType)}</TableCell>
          <TableCell data-label="Categoria superior">{model.names.get(item.parentId) ?? '—'}</TableCell>
        </>}
        <TableCell data-label="Referência">{item.reference || '—'}</TableCell>
        <TableCell data-label="Ações"><Button size="sm" variant="outline" onClick={() => edit({ mode: 'classification', kind, classification: item })}>Editar</Button></TableCell>
      </TableRow>)}</TableBody></Table> : <EmptyFinance>Nenhum registro encontrado.</EmptyFinance>}
    </OperationalTable>
  </FinanceCard>;
}

function Reports({ data, model, accounts, bounds, isDre }: ModelProps & { bounds: ReturnType<typeof financePeriod>; isDre: boolean }) {
  const [regime, setRegime] = useState<FinanceRegime>('accrual');
  const [category, setCategory] = useState('');
  const [center, setCenter] = useState('');
  const match = financeFilters(data, category, center);
  const selected = (regime === 'accrual' ? model.accrual : model.cash.filter(line => line.date <= data.today))
    .filter(line => inWindow(line.date, bounds.start, bounds.next) && match(line.entry));
  const result = financialResult(selected);
  const reportLines: [string, number][] = [
    ['Receitas operacionais', result.income], ['Custos', -result.cost], ['Resultado bruto', result.gross],
    ['Despesas operacionais', -result.expense], ['Resultado operacional gerencial', result.result],
  ];
  const exportDre = () => downloadFinanceCsv('dre-gerencial', ['Indicador', 'Valor (R$)'], reportLines.map(([label, cents]) => [label, cents / 100]));
  const titles = model.titles.filter(title => inWindow(title.dueDate, bounds.start, bounds.next) && match(title.entry));
  const cash = model.cash.filter(line => inWindow(line.date, bounds.start, bounds.next) && match(line.entry));
  const projected = cashProjection(model.cash.filter(line => match(line.entry)), model.titles.filter(title => match(title.entry)),
    bounds.start, bounds.next, data.today);
  return <>
    <div className="enterprise-finance-filters">
      <FinanceField label="Regime da DRE"><select value={regime} onChange={event => setRegime(event.target.value === 'cash' ? 'cash' : 'accrual')}>
        <option value="accrual">Competência</option><option value="cash">Caixa</option>
      </select></FinanceField>
      <ClassificationFilters options={financeClassificationOptions(data)} category={category} center={center} setCategory={setCategory} setCenter={setCenter}/>
    </div>
    <FinanceCard title={isDre ? 'Demonstração do resultado' : 'Exportações do período'} description={isDre
      ? 'Demonstração para acompanhamento gerencial. A escrituração oficial é feita pela contabilidade.' : 'Use os filtros para selecionar os dados de cada relatório.'}>
      {isDre && (selected.some(line => ['income', 'expense', 'cost'].includes(line.type)) ? <dl className="finance-dre">
        {reportLines.map(([label, cents]) => <div key={label}><dt>{label}</dt><dd>{centsMoney(cents)}</dd></div>)}
        <div><dt>Margem operacional</dt><dd>{result.margin === null ? '—' : percentLabel(result.margin)}</dd></div>
      </dl> : <EmptyFinance>Sem receitas, custos ou despesas para apurar neste período.</EmptyFinance>)}
      <div className="enterprise-finance-actions">
        <Button variant="outline" onClick={() => window.print()}>{isDre ? 'Imprimir DRE' : 'Imprimir relatório financeiro'}</Button>
        <Button variant="outline" onClick={exportDre} disabled={!selected.some(line => ['income', 'expense', 'cost'].includes(line.type))}><Download/>DRE em CSV</Button>
        {!isDre && <>
          <Button variant="outline" onClick={() => titleExport('contas-a-receber', titles.filter(isReceivable), model.names)} disabled={!titles.some(isReceivable)}><Download/>Contas a receber</Button>
          <Button variant="outline" onClick={() => titleExport('contas-a-pagar', titles.filter(title => !isReceivable(title)), model.names)} disabled={!titles.some(title => !isReceivable(title))}><Download/>Contas a pagar</Button>
          <Button variant="outline" onClick={() => lineExport('movimentacoes-financeiras', cash, accounts, model.names)} disabled={!cash.length}><Download/>Movimentações</Button>
          <Button variant="outline" onClick={() => downloadFinanceCsv('fluxo-de-caixa', ['Mês', 'Entradas (R$)', 'Saídas (R$)', 'Recebimentos previstos (R$)', 'Pagamentos previstos (R$)', 'Saldo projetado (R$)'],
            projected.map(row =>
              [row.start, row.receipts / 100, row.payments / 100, row.expectedReceipts / 100, row.expectedPayments / 100, row.expectedBalance === null ? '' : row.expectedBalance / 100]))}><Download/>Fluxo de caixa</Button>
        </>}
      </div>
    </FinanceCard>
    <section className="finance-print-report" aria-label={isDre ? 'DRE para impressão' : 'Relatório financeiro para impressão'}>
      <h1>{isDre ? 'DRE Gerencial' : 'Relatório financeiro'}</h1>
      <p>{data.organizationName} · {dateLabel(bounds.start)} a {dateLabel(addDaysToDateKey(bounds.next, -1))}</p>
      <h2>{regime === 'cash' ? 'Regime de caixa' : 'Regime de competência'}</h2>
      <table><thead><tr><th>Indicador</th><th>Valor</th></tr></thead>
        <tbody>{reportLines.map(([label, value]) => <tr key={label}><td>{label}</td><td>{centsMoney(value)}</td></tr>)}</tbody></table>
      {!isDre && <>
        <h2>Contas a pagar e receber no período</h2>
        <table><thead><tr><th>Vencimento</th><th>Descrição</th><th>Em aberto</th></tr></thead><tbody>
          {titles.filter(title => title.openCents > 0).map(title => <tr key={title.id}>
            <td>{dateLabel(title.dueDate)}</td><td>{title.description}</td><td>{centsMoney(title.openCents)}</td>
          </tr>)}
        </tbody></table>
        <h2>Fluxo de caixa</h2>
        <table><thead><tr><th>Período</th><th>Entradas</th><th>Saídas</th><th>Recebimentos previstos</th><th>Pagamentos previstos</th></tr></thead><tbody>
          {projected.map(row => <tr key={row.start}><td>{monthLabel(row.start)}</td><td>{centsMoney(row.receipts)}</td>
            <td>{centsMoney(row.payments)}</td><td>{centsMoney(row.expectedReceipts)}</td><td>{centsMoney(row.expectedPayments)}</td></tr>)}
        </tbody></table>
      </>}
    </section>
  </>;
}

export default function FinancePanel({ section, revision, onNotice, onSubscription, notificationTarget, onDismissNotification }: {
  section: Section; revision: number; onNotice: (message: string) => void; onSubscription: (clientId: number) => void;
  notificationTarget?: number | null; onDismissNotification?: () => void;
}) {
  const [data, setData] = useState<FinanceSnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<FinanceScope>('month');
  const [period, setPeriod] = useState(() => initialPeriod('month', saoPauloDateKey()));
  const [detail, setDetail] = useState<Detail | null>(null);
  const [editor, setEditor] = useState<FinanceEditor | null>(null);
  const [scan, setScan] = useState<FinanceScanSeed | null>(null);
  const [scanInspect, setScanInspect] = useState<Detail | null>(null);
  const [receipt, setReceipt] = useState<number | null>(null);
  const [documentRevision, setDocumentRevision] = useState(0);
  const currentLoad = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    currentLoad.current?.abort();
    const controller = new AbortController();
    currentLoad.current = controller;
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/finance/enterprise', { cache: 'no-store', signal: controller.signal });
      const result = await response.json() as FinanceSnapshot & { error?: string };
      if (!response.ok) throw new Error(result.error || 'Não foi possível carregar o Financeiro.');
      if (!controller.signal.aborted) setData(result);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Não foi possível carregar o Financeiro.');
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => { window.clearTimeout(timer); currentLoad.current?.abort(); };
  }, [load, revision]);
  const model = useMemo(() => data ? preparedFinance(data) : null, [data]);
  const today = data?.today ?? saoPauloDateKey();
  const bounds = financePeriod(scope, period, today);
  const accounts = [generalAccount, ...(data?.accounts ?? [])];
  const edit = (value: FinanceEditor) => { setDetail(null); onDismissNotification?.(); setEditor(value); };
  const openTitle = (title: FinanceTitle) => {
    if (title.subscription && title.clientId) onSubscription(title.clientId);
    else if (title.entry) setDetail({ entry: title.entry, title });
  };
  const openLine = (row: FinanceLine) => setDetail({ entry: row.entry });
  const catalog = section === 'suppliers' || section === 'categories' || section === 'centers' ? catalogKinds[section] : null;
  const hasPeriod = ['overview', 'movements', 'cash', 'reconciliation', 'dre', 'reports'].includes(section);
  const shared = data && model ? { data, model, accounts } : null;
  const linked = notificationTarget ? data?.entries.find(item => item.id === notificationTarget) : undefined;
  const activeDetail = detail ?? (linked ? { entry: linked, title: model?.titles.find(item => item.entry?.id === linked.id && !item.receipt) } : null);
  const closeDetail = () => { setDetail(null); onDismissNotification?.(); };
  return <div className="enterprise-finance">
    <header className="enterprise-finance-heading">
      <div><h1>{sectionHeading(section)}</h1>{data && <p>{data.organizationName}</p>}</div>
      <div className="enterprise-finance-actions">
        <Button variant="outline" size="icon" aria-label="Atualizar Financeiro" onClick={() => { setDocumentRevision(value => value + 1); void load(); }} disabled={loading}><RefreshCw/></Button>
        {data && <>
          {(section === 'overview' || section === 'movements') && <Button onClick={() => edit({ mode: 'postMovement' })}><Plus/>Nova movimentação</Button>}
          {(section === 'receivable' || section === 'payable') && <Button onClick={() => edit({ mode: 'schedule', type: section === 'payable' ? 'expense' : 'income' })}>
            <Plus/>{section === 'payable' ? 'Nova obrigação' : 'Novo recebível'}
          </Button>}
          {['overview', 'movements', 'payable', 'receivable', 'documents'].includes(section) && <Button variant="outline" onClick={() =>
            setScan(section === 'payable' || section === 'receivable' ? {
              mode: 'schedule', fields: { direction: section === 'payable' ? 'expense' : 'income' },
            } : {})}><Camera/>Digitalizar documento</Button>}
          {section === 'accounts' && <>
            {data.accounts.some(account => !account.archivedAt) && <Button variant="outline" onClick={() => edit({ mode: 'transfer' })}><ArrowLeftRight/>Transferir</Button>}
            <Button onClick={() => edit({ mode: 'account' })}><Landmark/>Nova conta</Button>
          </>}
          {section === 'reconciliation' && <Button variant="outline" onClick={() => edit({ mode: 'adjustBalance' })}>Ajustar saldo</Button>}
          {catalog && <Button onClick={() => edit({ mode: 'classification', kind: catalog })}><Plus/>Novo cadastro</Button>}
        </>}
      </div>
    </header>
    {error && <p className="finance-error" role="alert">{error}</p>}
    {notificationTarget && !linked && data && !loading && <output className="finance-muted">O lançamento vinculado a esta notificação está indisponível.</output>}
    {loading && !shared && <output>Carregando dados financeiros…</output>}
    {shared && hasPeriod && <div className="enterprise-finance-filters">
      <FinanceField label="Agrupar período por"><select value={scope} onChange={event => {
        const value = event.target.value as FinanceScope;
        setScope(value);
        setPeriod(initialPeriod(value, today));
      }}><option value="day">Dia</option><option value="month">Mês</option><option value="year">Ano</option></select></FinanceField>
      <FinanceField label="Período"><Input value={period} onChange={event => setPeriod(event.target.value)}
        type={scope === 'day' ? 'date' : scope === 'month' ? 'month' : 'number'} min={scope === 'year' ? 1900 : undefined}
        max={scope === 'year' ? 2199 : undefined}/></FinanceField>
    </div>}
    {shared && <>
      {section === 'overview' && <>
        <Executive {...shared} bounds={bounds} onTitle={openTitle} onLine={openLine}/>
        {shared.data.appLicenseCounts && <AppLicenseRecovery data={shared.data} model={shared.model} edit={edit}/>}
      </>}
      {(section === 'payable' || section === 'receivable') && <TitlesSection key={section} {...shared} payable={section === 'payable'} onOpen={openTitle}/>}
      {(section === 'movements' || section === 'reconciliation') && <MovementsSection key={section} {...shared}
        bounds={bounds} reconciliation={section === 'reconciliation'} onOpen={openLine}/>}
      {section === 'cash' && <CashFlow {...shared} bounds={bounds}/>}
      {section === 'accounts' && <AccountRegister {...shared} edit={edit} onLine={openLine}/>}
      {catalog && <Catalog key={catalog} {...shared} kind={catalog} edit={edit}/>}
      {section === 'documents' && <FiscalCatalog data={shared.data} revision={documentRevision} onReceipt={setReceipt}
        onEdit={document => setScan({ fiscalDocument: document })}/>}
      {(section === 'dre' || section === 'reports') && <Reports key={section} {...shared} bounds={bounds} isDre={section === 'dre'}/>}
      {section === 'bi' && <BusinessIntelligence data={shared.data} model={shared.model}/>}
      {activeDetail && !scan && !receipt && <LedgerDetail {...shared} detail={activeDetail} edit={edit} onScan={setScan}
        onClose={closeDetail} onOpen={entry => setDetail({ entry })} onReceipt={setReceipt}/>}
      {scanInspect && <LedgerDetail {...shared} detail={scanInspect} onClose={() => setScanInspect(null)} onOpen={entry => setScanInspect({ entry })}/>}
      {receipt && !scan && <FinanceReceiptDialog id={receipt} onClose={() => setReceipt(null)}
        onReplace={file => setScan({ mode: 'link', targetId: file.transactionId, replace: file })}
        onDeleted={() => { setReceipt(null); onNotice('Comprovante excluído.'); void load(); }}/>}
      {scan && <FinanceDocumentDialog seed={scan} data={shared.data} titles={shared.model.titles} open={!scanInspect} onClose={() => setScan(null)} onInspect={id => {
        const entry = shared.data.entries.find(item => item.id === id);
        if (entry) setScanInspect({ entry, title: shared.model.titles.find(item => item.entry?.id === id) });
      }} onSaved={mode => {
        setScan(null);
        setEditor(null);
        setDocumentRevision(value => value + 1);
        if (scan.mode !== 'link') setDetail(null);
        onNotice(scan.replace ? 'Comprovante atualizado.' : mode === 'pending' ? 'Documento salvo para revisão.'
          : mode === 'archive' ? 'Documento arquivado.' : mode === 'edit' ? 'Revisão fiscal salva.' : 'Documento registrado no Financeiro.');
        void load();
      }}/>}
      {editor && <FinanceDialog model={editor} data={shared.data} open={!scan} onScan={setScan} onClose={() => setEditor(null)} onSaved={() => {
        setEditor(null);
        const accountNotices: Partial<Record<FinanceEditor['mode'], string>> = {
          archiveAccount: 'Conta arquivada.', restoreAccount: 'Conta reativada.', deleteAccount: 'Conta excluída.',
        };
        onNotice(accountNotices[editor.mode] ?? 'Operação financeira registrada.');
        void load();
      }}/>}
    </>}
  </div>;
}
