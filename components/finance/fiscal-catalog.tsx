'use client';

import { useEffect, useState, type SyntheticEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { centsMoney, dateLabel, FinanceField } from '@/components/finance/finance-ui';
import { documentKinds } from '@/lib/finance-document-fields';
import type { getFiscalDocument, getFiscalRevision, listFiscalDocuments } from '@/lib/finance-fiscal-catalog';
import type { FinanceSnapshot } from '@/lib/enterprise-finance';
import { fiscalItemLabels } from '@/lib/finance-fiscal-fields';

type PageSource = Awaited<ReturnType<typeof listFiscalDocuments>>;
type Page = { rows: PageSource['rows'][number][]; next: number | null };
type Detail = Awaited<ReturnType<typeof getFiscalDocument>>;
type Revision = Awaited<ReturnType<typeof getFiscalRevision>>;
const endpoint = '/api/finance/documents';
const states: Record<string, string> = { pending: 'Pendente de revisão', archived: 'Arquivado', linked: 'Vinculado' };
const kinds = documentKinds as Record<string, string>;

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || 'Não foi possível acessar os documentos.');
  return body;
}

export default function FiscalCatalog({ data, revision, onEdit, onReceipt }: {
  data: FinanceSnapshot; revision: number; onEdit: (document: Detail) => void; onReceipt: (id: number) => void;
}) {
  const [filters, setFilters] = useState('');
  const [legacy, setLegacy] = useState(false);
  const [result, setResult] = useState<Page | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [version, setVersion] = useState<Revision | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const query = (legacy ? 'legacy=1&' : '') + filters;
  useEffect(() => {
    const controller = new AbortController();
    void get<Page>(endpoint + '?' + query, controller.signal).then(setResult).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [query, revision]);
  const search = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
    setFilters(params.toString());
  };
  const loadMore = async () => {
    if (!result?.next || busy) return;
    setBusy(true);
    try {
      const next = await get<Page>(endpoint + '?' + query + '&before=' + result.next);
      setResult({ rows: [...result.rows, ...next.rows], next: next.next });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  const open = async (id: number) => {
    setVersion(null);
    setError('');
    try { setDetail(await get<Detail>(endpoint + '?fiscal=' + id)); }
    catch (failure) { setError((failure as Error).message); }
  };
  const downloadCsv = async (mode: 'documents' | 'items') => {
    setBusy(true);
    setError('');
    try {
      let before = '';
      const chunks: string[] = [];
      do {
        const response = await fetch(endpoint + '?' + filters + '&export=' + mode + (before ? '&before=' + before : ''));
        if (!response.ok) throw new Error('Não foi possível exportar os documentos filtrados.');
        const text = await response.text();
        chunks.push(before ? text.slice(text.indexOf('\n') + 1) : text);
        before = response.headers.get('X-Next-Document') ?? '';
      } while (before);
      const href = URL.createObjectURL(new Blob(['\uFEFF', chunks.filter(Boolean).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = href;
      link.download = mode === 'items' ? 'itens-fiscais.csv' : 'documentos-fiscais.csv';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  const history = async (id: number, number: number) => {
    try { setVersion(await get<Revision>(endpoint + `?fiscal=${id}&revision=${number}`)); }
    catch (failure) { setError((failure as Error).message); }
  };
  const rows = result?.rows ?? [];
  const activeReview = version ?? detail;
  return <section className="fiscal-catalog" aria-label="Central de Documentos Fiscais">
    <div className="enterprise-finance-actions">
      <Button variant={legacy ? 'outline' : 'default'} onClick={() => { setLegacy(false); setFilters(''); }}>Documentos fiscais</Button>
      <Button variant={legacy ? 'default' : 'outline'} onClick={() => { setLegacy(true); setFilters(''); }}>Anexos anteriores</Button>
    </div>
    <form key={String(legacy)} className="fiscal-filter-grid" onSubmit={search}>
      <FinanceField label="Fornecedor, cliente, CPF/CNPJ, número ou chave"><Input name="q" type="search"/></FinanceField>
      {!legacy && <>
        <FinanceField label="Código ou descrição do produto"><Input name="product" type="search"/></FinanceField>
        <FinanceField label="Tipo de documento"><select name="kind"><option value="">Todos</option>
          {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></FinanceField>
        <FinanceField label="Situação do documento"><select name="status"><option value="">Todas</option>
          {Object.entries(states).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></FinanceField>
        <details className="finance-form-full"><summary>Mais filtros</summary><div className="fiscal-filter-grid">
          <FinanceField label="Operação"><select name="direction"><option value="">Todas</option><option value="expense">Despesas</option>
            <option value="income">Receitas</option><option value="cost">Custos</option><option value="investment">Investimentos</option></select></FinanceField>
          <FinanceField label="Emitido a partir de"><Input name="from" type="date"/></FinanceField>
          <FinanceField label="Emitido até"><Input name="until" type="date"/></FinanceField>
          <FinanceField label="Valor mínimo"><Input name="min" inputMode="decimal"/></FinanceField>
          <FinanceField label="Valor máximo"><Input name="max" inputMode="decimal"/></FinanceField>
          <FinanceField label="Situação financeira"><select name="financial"><option value="">Todas</option>
            <option value="unlinked">Sem lançamento</option><option value="planned">Planejada</option>
            <option value="realized">Realizada</option><option value="cancelled">Cancelada</option>
          </select></FinanceField>
          {([['category', 'Categoria', 'category'], ['center', 'Centro de custo', 'cost_center']] as const).map(([name, label, kind]) =>
            <FinanceField key={name} label={label}><select name={name}><option value="">Todos</option>
              {data.classifications.filter(item => item.kind === kind).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></FinanceField>)}
        </div></details>
      </>}
      <div className="enterprise-finance-actions finance-form-full"><Button type="submit">Pesquisar</Button>
        {!legacy && <>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void downloadCsv('documents')}>Exportar documentos</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void downloadCsv('items')}>Exportar itens</Button>
          <Button type="button" variant="outline" onClick={() => window.print()}>Imprimir relatório</Button>
        </>}
      </div>
    </form>
    {error && <p className="finance-error" role="alert">{error}</p>}
    {!result ? <output>Carregando documentos…</output> : rows.length === 0 ? <p>Nenhum documento encontrado.</p> :
      <div className="fiscal-table-scroll"><table className="enterprise-finance-table" aria-label="Documentos fiscais">
        <thead><tr><th>Documento</th><th>Fornecedor ou beneficiário</th><th>Emissão</th><th>Valor</th><th>Situação</th></tr></thead>
        <tbody>{rows.map(row => <tr key={'id' in row ? 'f' + row.id : 'r' + row.receiptId}>
          <td><Button variant="link" size="sm" onClick={() => 'id' in row ? void open(row.id) : onReceipt(row.receiptId)}>{row.number || row.name}</Button>
            <small>{kinds[row.kind] ?? row.kind}</small></td>
          <td>{row.party || '—'}</td><td>{row.issueDate ? dateLabel(row.issueDate) : '—'}</td>
          <td>{row.amountCents != null ? centsMoney(Number(row.amountCents)) : '—'}</td><td>{states[row.status]}</td>
        </tr>)}</tbody>
      </table></div>}
    {result?.next && <Button variant="outline" disabled={busy} onClick={() => void loadMore()}>Carregar mais</Button>}
    <Dialog open={Boolean(detail)} onOpenChange={open => { if (!open) setDetail(null); }}>
      {detail && activeReview && <DialogContent className="app-dialog enterprise-finance-dialog">
        <DialogHeader><DialogTitle>Documento fiscal</DialogTitle><DialogDescription>{detail.name}</DialogDescription></DialogHeader>
        <dl className="subscription-summary">
          <div><dt>Documento</dt><dd>{activeReview.fields.number || '—'}</dd></div>
          <div><dt>Emitente</dt><dd>{activeReview.fiscal.issuer.name || activeReview.fields.party || '—'}</dd></div>
          <div><dt>Destinatário</dt><dd>{activeReview.fiscal.recipient.name || '—'}</dd></div>
          <div><dt>Responsável pelo registro</dt><dd>{detail.addedBy || '—'}</dd></div>
          <div><dt>Situação</dt><dd>{states[detail.status]}</dd></div>
        </dl>
        <div className="enterprise-finance-actions">
          {detail.mime !== 'application/xml' && <a href={endpoint + `?fiscal=${detail.id}&original=inline`} target="_blank" rel="noreferrer">Ver original</a>}
          <a href={endpoint + `?fiscal=${detail.id}&original=1`} download>Baixar original</a>
          <Button onClick={() => { setDetail(null); onEdit(detail); }}>Revisar dados</Button>
          {version && <Button variant="outline" onClick={() => setVersion(null)}>Voltar à versão atual</Button>}
        </div>
        {activeReview.fiscal.items.length > 0 && <details open><summary>Produtos e serviços ({activeReview.fiscal.items.length})</summary>
          <ol className="finance-history">{activeReview.fiscal.items.map((item, index) => <li key={index}>
            <strong>{item.code} {item.description}</strong><small>{Object.entries(item).filter(([key]) => key !== 'code' && key !== 'description')
              .map(([field, value]) => (fiscalItemLabels[field as keyof typeof fiscalItemLabels] || field) + ' ' + value).join(' · ')}</small>
          </li>)}</ol>
        </details>}
        {detail.transactions.length > 0 && <details><summary>Lançamentos vinculados</summary><ul className="finance-history">
          {detail.transactions.map(item => <li key={item.id}>#{item.id} · {item.description} · {dateLabel(item.date)}</li>)}
        </ul></details>}
        <details><summary>Histórico de revisões</summary><ol className="finance-history">
          {detail.history.map(item => <li key={item.revision}>
            <strong>Revisão {item.revision} · {item.actor || '—'}</strong>
            <small>{new Date(item.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</small>
            <Button variant="ghost" size="sm" onClick={() => void history(detail.id, item.revision)}>Consultar revisão</Button>
          </li>)}
        </ol></details>
      </DialogContent>}
    </Dialog>
  </section>;
}
