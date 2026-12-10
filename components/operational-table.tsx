'use client';

import { useId, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export type TableOrdering<Row> = { key: string; label: string; compare: (a: Row, b: Row) => number };

const PAGE_SIZE = 15;
const compare = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
export const compareTableText = (a: string, b: string) => compare.compare(a, b);
const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

export function OperationalTable<Row>({ rows, ordering, searchText, searchLabel = 'Buscar na lista', exportRows,
  defaultOrder = 'Ordem padrão', children }: {
  rows: Row[];
  ordering: TableOrdering<Row>[];
  searchText?: (row: Row) => string;
  searchLabel?: string;
  defaultOrder?: string;
  exportRows?: (matching: Row[]) => void;
  children: (visible: Row[], filtered: boolean) => ReactNode;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('');
  const [page, setPage] = useState(1);
  const term = normalize(query);
  const matching = term && searchText ? rows.filter(row => normalize(searchText(row)).includes(term)) : rows;
  const selected = ordering.find(option => option.key === sort);
  const sorted = selected ? [...matching].sort(selected.compare) : matching;
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const first = (current - 1) * PAGE_SIZE;
  const visible = sorted.slice(first, first + PAGE_SIZE);

  return <>
    <div className="table-tools">
      {searchText && <div className="table-search">
        <label htmlFor={`${id}-query`}>{searchLabel}</label>
        <div><Search aria-hidden="true" /><Input id={`${id}-query`} type="search" value={query} onChange={event => {
          setQuery(event.target.value);
          setPage(1);
        }} /></div>
      </div>}
      {ordering.length > 0 && <div className="table-sort">
        <label htmlFor={`${id}-order`}>Ordenar por</label>
        <select id={`${id}-order`} value={sort} onChange={event => {
          setSort(event.target.value);
          setPage(1);
        }}>
          <option value="">{defaultOrder}</option>
          {ordering.map(option => <option value={option.key} key={option.key}>{option.label}</option>)}
        </select>
      </div>}
      {exportRows && <Button variant="outline" type="button" disabled={!sorted.length} onClick={() => exportRows(sorted)}>
        <Download aria-hidden="true" />Exportar CSV
      </Button>}
    </div>
    {children(visible, Boolean(term))}
    {sorted.length > 0 && <div className="table-pagination">
      <output>{first + 1}–{first + visible.length} de {sorted.length}</output>
      {pages > 1 && <nav aria-label="Páginas da lista">
        <Button variant="outline" size="icon" aria-label="Página anterior" disabled={current === 1}
          onClick={() => setPage(current - 1)}><ChevronLeft aria-hidden="true" /></Button>
        <span>Página {current} de {pages}</span>
        <Button variant="outline" size="icon" aria-label="Próxima página" disabled={current === pages}
          onClick={() => setPage(current + 1)}><ChevronRight aria-hidden="true" /></Button>
      </nav>}
    </div>}
  </>;
}
