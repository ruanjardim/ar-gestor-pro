'use client';

import { useDeferredValue, useId, useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { TableOrdering } from '@/components/operational-table';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  clientRegistryOrders,
  clientRegistryPrimaryPhone,
  clientRegistryQuery,
  clientRegistrySearchText,
  compareClientRegistry,
  formatClientRegistryDueDate,
  matchesClientRegistryQuery,
  type ClientRegistryRecord,
} from '@/lib/client-registry';
import { formatBrazilianPhone } from '@/lib/phone';

const renderBatch = 80;
const numberFormat = new Intl.NumberFormat('pt-BR');

type RegistryBilling<Row> = {
  amountLabel: 'Valor do ciclo' | 'Valor pendente';
  lastPayment?: (client: Row) => string | null;
  describe: (client: Row) => {
    amount: string;
    status: { key: string; label: string; title?: string };
    overdueDays?: number;
    dueNotice?: string;
  };
};

type RegistryViewportProps<Row> = {
  rows: readonly Row[];
  tableLabel: string;
  emptyMessage: string;
  billing?: RegistryBilling<Row>;
  onOpen: (client: Row) => void;
};

function MissingValue() {
  return <span className="client-registry-empty" aria-label="Não informado">—</span>;
}

function RegistryViewport<Row extends ClientRegistryRecord>({
  rows, tableLabel, emptyMessage, billing, onOpen,
}: RegistryViewportProps<Row>) {
  const [limit, setLimit] = useState(renderBatch);
  const lastPayment = billing?.lastPayment;

  return <section
    className="client-registry-viewport"
    aria-label={'Rolagem da tabela ' + tableLabel}
    onScroll={event => {
      const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
      if (limit < rows.length && scrollHeight - scrollTop - clientHeight < 240) {
        setLimit(current => Math.min(current + renderBatch, rows.length));
      }
    }}
  >
    <Table className={'client-registry-table' + (billing ? ' client-registry-billing-table' : '') + (lastPayment ? ' client-registry-payment-table' : '')} aria-label={tableLabel} aria-rowcount={rows.length + 1}>
      <TableCaption className="sr-only">Selecione o nome ou a linha de um cliente para abrir o cadastro completo.</TableCaption>
      <colgroup>
        <col className="client-registry-col-id" />
        <col className="client-registry-col-name" />
        <col className="client-registry-col-phone" />
        {!billing && <col className="client-registry-col-email" />}
        <col className="client-registry-col-due" />
        {lastPayment && <col className="client-registry-col-payment" />}
        {billing && <><col className="client-registry-col-amount" /><col className="client-registry-col-status" /></>}
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">ID</TableHead>
          <TableHead scope="col">Nome do cliente</TableHead>
          <TableHead scope="col">{billing ? 'Telefone' : 'Telefone principal'}</TableHead>
          {!billing && <TableHead scope="col">E-mail</TableHead>}
          <TableHead scope="col">Vencimento</TableHead>
          {lastPayment && <TableHead scope="col">Último pagamento</TableHead>}
          {billing && <><TableHead scope="col">{billing.amountLabel}</TableHead><TableHead scope="col">Status</TableHead></>}
        </TableRow>
      </TableHeader>
      <TableBody>{rows.slice(0, limit).map(client => {
        const code = client.registryCode;
        const phone = formatBrazilianPhone(clientRegistryPrimaryPhone(client));
        const email = client.email?.trim();
        const due = formatClientRegistryDueDate(client.dueDate);
        const paidOn = lastPayment?.(client);
        const financial = billing?.describe(client);
        const overdue = financial?.overdueDays ?? 0;
        return <TableRow key={client.id} className="client-registry-row" onClick={() => onOpen(client)}>
          <TableCell className="client-registry-id" title={code == null ? undefined : String(code)}>
            {code ?? <MissingValue />}
          </TableCell>
          <TableCell>
            <button
              type="button"
              className="client-registry-name"
              aria-label={'Abrir cadastro de ' + client.name + (code == null ? '' : ', ID ' + code)}
              title={client.name}
              onClick={event => {
                event.stopPropagation();
                onOpen(client);
              }}
            >{client.name}</button>
          </TableCell>
          <TableCell title={phone || undefined}>{phone || <MissingValue />}</TableCell>
          {!billing && <TableCell title={email || undefined}>{email || <MissingValue />}</TableCell>}
          <TableCell>
            {due ? <time dateTime={client.dueDate}>{due}</time> : <MissingValue />}
            {overdue > 0 && <small className="client-registry-overdue"> · {overdue} {overdue === 1 ? 'dia' : 'dias'} em atraso</small>}
            {financial?.dueNotice && <small className="client-registry-date-note">{financial.dueNotice}</small>}
          </TableCell>
          {lastPayment && <TableCell>{paidOn ? <time dateTime={paidOn}>{formatClientRegistryDueDate(paidOn)}</time> : <MissingValue />}</TableCell>}
          {financial && <>
            <TableCell className="client-registry-amount">{financial.amount}</TableCell>
            <TableCell>
              <span className={'status status-' + financial.status.key} title={financial.status.title ?? financial.status.label}>
                {financial.status.label}
              </span>
            </TableCell>
          </>}
        </TableRow>;
      })}</TableBody>
    </Table>
    {!rows.length && <output className="client-registry-empty-state">{emptyMessage}</output>}
  </section>;
}

export function ClientRegistryTable<Row extends ClientRegistryRecord>({
  rows, emptyMessage, onOpen, tableLabel, defaultOrderLabel, initialOrder, extraOrdering,
  filters, filterKey, searchLabel = 'Pesquisar por ID, nome ou telefone', searchValue, onSearchChange, searchDetails, billing,
}: RegistryViewportProps<Row> & {
  defaultOrderLabel?: string;
  initialOrder?: (typeof clientRegistryOrders)[number]['key'];
  extraOrdering?: readonly TableOrdering<Row>[];
  filters?: ReactNode;
  filterKey?: string;
  searchLabel?: string;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchDetails?: (client: Row) => string;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const [order, setOrder] = useState<string>(initialOrder ?? (defaultOrderLabel ? 'original' : 'id-asc'));
  const currentSearch = searchValue ?? search;
  const deferredSearch = useDeferredValue(currentSearch);
  const query = useMemo(() => clientRegistryQuery(deferredSearch), [deferredSearch]);
  const index = useMemo(() => rows.map(client => clientRegistrySearchText(client, searchDetails?.(client))), [rows, searchDetails]);
  const results = useMemo(() => {
    const matched = query.text ? rows.filter((client, indexPosition) => matchesClientRegistryQuery(client, index[indexPosition], query)) : rows;
    const standard = clientRegistryOrders.find(item => item.key === order);
    if (standard) return [...matched].sort((a, b) => compareClientRegistry(a, b, standard.key));
    const extra = extraOrdering?.find(item => item.key === order);
    return extra ? [...matched].sort(extra.compare) : matched;
  }, [rows, query, index, order, extraOrdering]);

  return <>
    <div className="table-tools client-registry-tools">
      <div className="table-search">
        <label htmlFor={id + '-search'}>{searchLabel}</label>
        <div>
          <Search aria-hidden="true" />
          <Input id={id + '-search'} type="search" value={currentSearch} onChange={event => (onSearchChange ?? setSearch)(event.target.value)} />
        </div>
      </div>
      {filters && <div className="client-registry-filter">{filters}</div>}
      <div className="table-sort">
        <label htmlFor={id + '-order'}>Ordenar por</label>
        <select id={id + '-order'} value={order} onChange={event => setOrder(event.target.value)}>
          {defaultOrderLabel && <option value="original">{defaultOrderLabel}</option>}
          {clientRegistryOrders.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
          {extraOrdering?.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
      </div>
      <output className="client-registry-count">{numberFormat.format(results.length)} {results.length === 1 ? 'cliente' : 'clientes'}</output>
    </div>
    <RegistryViewport
      key={JSON.stringify([query.text, order, filterKey])}
      rows={results}
      tableLabel={tableLabel}
      onOpen={onOpen}
      billing={billing}
      emptyMessage={query.text ? 'Nenhum cliente encontrado.' : emptyMessage}
    />
  </>;
}
