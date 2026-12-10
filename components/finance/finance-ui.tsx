'use client';

import { Children, cloneElement, isValidElement, type ReactNode, useId } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OperationalTable, compareTableText, type TableOrdering } from '@/components/operational-table';
import { financeCategory } from '@/lib/finance-analytics';
import {
  accountOf, financeSources, financialTypes, isFinancialType, isReceivable, type FinanceAccount,
  type FinanceLine, type FinanceTitle,
} from '@/lib/enterprise-finance';

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const date = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' });
const month = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'short', year: '2-digit' });
export const centsMoney = (cents: number) => brl.format(cents / 100);
export const percentLabel = (ratio: number) => new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 }).format(ratio);
export const dateLabel = (value?: string | null) => value ? date.format(new Date(value + 'T12:00:00Z')) : '—';
export const monthLabel = (value: string) => month.format(new Date(value + 'T12:00:00Z'));

export function FinanceField({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const [control, ...supplement] = Children.toArray(children);
  return <div className="enterprise-finance-field">
    <label htmlFor={id}>{label}</label>
    {isValidElement<{ id?: string }>(control) ? cloneElement(control, { id }) : control}
    {supplement}
  </div>;
}

export function FinanceCard({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <Card className="enterprise-finance-card"><CardContent>
    <h2>{title}</h2>
    {description && <p className="finance-muted">{description}</p>}
    {children}
  </CardContent></Card>;
}

export function EmptyFinance({ children }: { children: ReactNode }) {
  return <p className="enterprise-finance-empty">{children}</p>;
}

export const titleStatus = {
  pending: 'Pendente', partial: 'Parcial', overdue: 'Vencido', settled: 'Liquidado', cancelled: 'Cancelado',
};

export function TitleStatus({ row }: { row: FinanceTitle }) {
  const color = row.overdue ? 'vencido' : row.status === 'settled' ? 'em-dia' : row.status === 'partial' ? 'hoje' : 'isento';
  return <span className={'status status-' + color}>{titleStatus[row.status]}{row.overdue && row.status === 'partial' ? ' · vencido' : ''}</span>;
}

export function downloadFinanceCsv(name: string, header: string[], rows: Array<Array<string | number>>) {
  const cell = (value: string | number) => {
    const text = typeof value === 'number' ? String(value).replace('.', ',') : value;
    const escaped = typeof value === 'string' && /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
    return '"' + escaped.replaceAll('"', '""') + '"';
  };
  const data = [header, ...rows].map(row => row.map(cell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', data], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name + '.csv';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const titleOrdering: TableOrdering<FinanceTitle>[] = [
  { key: 'due', label: 'Vencimento mais antigo', compare: (a, b) => a.dueDate.localeCompare(b.dueDate) },
  { key: 'description', label: 'Descrição (A–Z)', compare: (a, b) => compareTableText(a.description, b.description) },
  { key: 'amount', label: 'Maior saldo em aberto', compare: (a, b) => b.openCents - a.openCents },
];
const lineOrdering: TableOrdering<FinanceLine>[] = [
  { key: 'recent', label: 'Data mais recente', compare: (a, b) => b.date.localeCompare(a.date) },
  { key: 'oldest', label: 'Data mais antiga', compare: (a, b) => a.date.localeCompare(b.date) },
  { key: 'amount', label: 'Maior valor', compare: (a, b) => Math.abs(b.cashDelta) - Math.abs(a.cashDelta) },
];

export function titleExport(name: string, rows: FinanceTitle[], names: Map<number, string>) {
  downloadFinanceCsv(name, ['Descrição', 'Parte', 'Tipo', 'Categoria', 'Centro de custo', 'Emissão', 'Competência', 'Vencimento', 'Recebimento', 'Valor original (R$)', 'Em aberto (R$)', 'Situação'],
    rows.map(row => [
      row.description, row.counterparty ?? '', isReceivable(row) ? 'A receber' : 'A pagar',
      financeCategory(row.entry, names), names.get(row.entry?.details?.costCenterId ?? 0) ?? '',
      row.entry?.details?.issueDate ?? '', row.entry?.details?.competenceDate ?? '', row.receipt ? '' : row.dueDate, row.receipt ? row.dueDate : '',
      row.cents / 100, row.openCents / 100, titleStatus[row.status],
    ]));
}

export function TitlesTable({ rows, names, onOpen }: {
  rows: FinanceTitle[]; names: Map<number, string>; onOpen: (row: FinanceTitle) => void;
}) {
  return <OperationalTable rows={rows} ordering={titleOrdering} searchLabel="Buscar título"
    searchText={row => [row.description, row.counterparty, financeCategory(row.entry, names)].join(' ')}
    exportRows={matching => titleExport('titulos-financeiros', matching, names)}>
    {visible => visible.length ? <Table className="responsive-table enterprise-finance-table">
      <TableHeader><TableRow>
        <TableHead>Título</TableHead><TableHead>Categoria</TableHead><TableHead>Data</TableHead>
        <TableHead>Valor original</TableHead><TableHead>Em aberto</TableHead><TableHead>Situação</TableHead><TableHead>Ações</TableHead>
      </TableRow></TableHeader>
      <TableBody>{visible.map(row => <TableRow key={row.id}>
        <TableCell data-label="Título"><strong>{row.description}</strong><small>{row.counterparty || (isReceivable(row) ? 'A receber' : 'A pagar')}</small></TableCell>
        <TableCell data-label="Categoria">{financeCategory(row.entry, names)}{row.entry?.details?.costCenterId && <small>{names.get(row.entry.details.costCenterId)}</small>}</TableCell>
        <TableCell data-label={row.receipt ? 'Recebimento' : 'Vencimento'}>{dateLabel(row.dueDate)}<small>{row.receipt ? 'Recebimento' : 'Vencimento'}</small></TableCell>
        <TableCell data-label="Valor original" className="finance-value">{centsMoney(row.cents)}</TableCell>
        <TableCell data-label="Em aberto" className="finance-value">{centsMoney(row.openCents)}</TableCell>
        <TableCell data-label="Situação"><TitleStatus row={row}/></TableCell>
        <TableCell data-label="Ações"><Button type="button" size="sm" variant="outline" onClick={() => onOpen(row)}>
          {row.subscription ? 'Abrir assinatura' : 'Ver título'}
        </Button></TableCell>
      </TableRow>)}</TableBody>
    </Table> : <EmptyFinance>Nenhum título encontrado neste recorte.</EmptyFinance>}
  </OperationalTable>;
}

export function lineLabel(row: FinanceLine) {
  if (row.type === 'transfer') {
    if (row.entry.details?.reversesId) return 'Estorno de transferência';
    return row.cashDelta < 0 ? 'Transferência enviada' : 'Transferência recebida';
  }
  if (row.type === 'adjustment') return 'Ajuste de conciliação';
  if (row.entry.source === financeSources.opening) return 'Saldo inicial';
  return row.entry.source === financeSources.reversal ? 'Estorno · ' + financialTypes[row.type] : financialTypes[row.type];
}

export function lineExport(name: string, rows: FinanceLine[], accounts: FinanceAccount[], names: Map<number, string>) {
  const accountNames = new Map(accounts.map(account => [account.id, account.name]));
  downloadFinanceCsv(name, ['Data', 'Descrição', 'Tipo', 'Categoria', 'Centro de custo', 'Conta', 'Variação no caixa (R$)', 'Conciliação'],
    rows.map(line => [
      line.date, line.entry.description, lineLabel(line), financeCategory(line.entry, names),
      names.get(line.entry.details?.costCenterId ?? 0) ?? '', accountNames.get(accountOf(line.entry)) ?? '',
      line.cashDelta / 100, line.entry.details?.reconciledOn ?? '',
    ]));
}

export function MovementsTable({ rows, accounts, names, onOpen, reconciliation }: {
  rows: FinanceLine[]; accounts: FinanceAccount[]; names: Map<number, string>;
  onOpen: (row: FinanceLine) => void; reconciliation?: boolean;
}) {
  const accountNames = new Map(accounts.map(account => [account.id, account.name]));
  return <OperationalTable rows={rows} ordering={lineOrdering} searchLabel="Buscar movimentação"
    searchText={line => [line.entry.description, lineLabel(line), financeCategory(line.entry, names), accountNames.get(accountOf(line.entry))].join(' ')}
    exportRows={matching => lineExport('movimentacoes-financeiras', matching, accounts, names)}>
    {visible => visible.length ? <Table className="responsive-table enterprise-finance-table">
      <TableHeader><TableRow>
        <TableHead>Movimentação</TableHead><TableHead>Conta</TableHead><TableHead>Data</TableHead>
        <TableHead>Valor</TableHead>
        {reconciliation && <TableHead>Conciliação</TableHead>}
        <TableHead>Ações</TableHead>
      </TableRow></TableHeader>
      <TableBody>{visible.map(line => <TableRow key={line.entry.id}>
        <TableCell data-label="Movimentação"><strong>{line.entry.description}</strong><small>{lineLabel(line)} · {financeCategory(line.entry, names)}</small></TableCell>
        <TableCell data-label="Conta">{accountNames.get(accountOf(line.entry))}</TableCell>
        <TableCell data-label="Data">{dateLabel(line.date)}</TableCell>
        <TableCell data-label="Valor" className={'finance-value ' + (line.cashDelta < 0 ? 'finance-debit' : '')}>{centsMoney(line.cashDelta)}</TableCell>
        {reconciliation && <TableCell data-label="Conciliação">{line.entry.details?.reconciledOn ? 'Conciliado' : 'Pendente'}</TableCell>}
        <TableCell data-label="Ações"><Button type="button" size="sm" variant="outline" onClick={() => onOpen(line)}>Ver movimentação</Button></TableCell>
      </TableRow>)}</TableBody>
    </Table> : <EmptyFinance>Nenhuma movimentação encontrada neste recorte.</EmptyFinance>}
  </OperationalTable>;
}

export const displayType = (type: string) => isFinancialType(type) ? financialTypes[type] : type === 'transfer' ? 'Transferência' : type;
