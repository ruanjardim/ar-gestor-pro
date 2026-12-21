'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FinanceField } from '@/components/finance/finance-ui';
import { fiscalIdentityLabels, fiscalPartyLabels, fiscalTotalLabels, fiscalItemLabels, maxFiscalItems,
  type FiscalDocument, type FiscalItem, type ReadingConfidence } from '@/lib/finance-fiscal-fields';

export function FieldConfidence({ value }: { value?: number }) {
  if (value == null) return null;
  if (value < 0) return <small className="finance-muted">Revisado manualmente</small>;
  return <small className={value < 75 ? 'finance-document-missing' : 'finance-muted'}>
    {value < 75 ? 'Conferir leitura' : 'Reconhecido'} · {value}%
  </small>;
}

export function FiscalEditor({ value, confidence, change }: {
  value: FiscalDocument; confidence: ReadingConfidence; change: (value: FiscalDocument) => void;
}) {
  const groups = [
    ['identity', 'Identificação fiscal', fiscalIdentityLabels], ['issuer', 'Emitente', fiscalPartyLabels],
    ['recipient', 'Destinatário', fiscalPartyLabels], ['totals', 'Totais e tributos', fiscalTotalLabels],
  ] as const;
  const core = ['code', 'description', 'ncm', 'cfop', 'cst', 'unit', 'quantity', 'unitPrice', 'discount', 'total'] as const;
  const detail = (Object.keys(fiscalItemLabels) as (keyof FiscalItem)[]).filter(key => !core.some(item => item === key));
  function itemInput(row: FiscalItem, index: number, key: keyof FiscalItem) {
    return <>
      <Input aria-label={fiscalItemLabels[key] + ' do item ' + (index + 1)} value={row[key] ?? ''}
        maxLength={key === 'notes' ? 500 : key === 'description' ? 300 : 180} onChange={event => {
          const text = event.target.value;
          change({ ...value, items: value.items.map((item, at) => at === index ? { ...item, [key]: text } : item) });
        }}/>
      <FieldConfidence value={confidence['items.' + index + '.' + key]}/>
    </>;
  }
  return <section className="finance-form-full fiscal-details" aria-label="Dados fiscais">
    {groups.map(([key, heading, labels]) => <details key={key}>
      <summary>{heading}</summary>
      <div className="fiscal-filter-grid">
        {Object.entries(labels).map(([field, label]) => {
          const values = value[key] as Record<string, string>;
          return <div key={field}>
            <FinanceField label={key === 'issuer' || key === 'recipient' ? heading + ' · ' + label : label}><Input value={values[field] ?? ''} maxLength={field === 'address' ? 300 : 180}
              onChange={event => change({ ...value, [key]: { ...values, [field]: event.target.value } })}/></FinanceField>
            <FieldConfidence value={confidence[key + '.' + field]}/>
          </div>;
        })}
      </div>
    </details>)}
    <details open={value.items.length > 0}>
      <summary>Produtos e serviços ({value.items.length})</summary>
      {value.items.length > 0 && <div className="fiscal-table-scroll" aria-label="Tabela editável de itens">
        <table className="enterprise-finance-table fiscal-item-table">
          <thead><tr>{core.map(key => <th key={key}>{fiscalItemLabels[key]}</th>)}<th>Ações</th></tr></thead>
          <tbody>{value.items.map((item, index) => <tr key={index}>
            {core.map(key => <td key={key}>{itemInput(item, index, key)}</td>)}
            <td><Button type="button" variant="ghost" size="sm" onClick={() => change({ ...value, items: value.items.filter((_, at) => at !== index) })}>Remover</Button></td>
          </tr>)}</tbody>
        </table>
      </div>}
      {value.items.map((item, index) => <details key={index}><summary>Tributos e observações do item {index + 1}</summary>
        <div className="fiscal-filter-grid">{detail.map(key => <FinanceField key={key} label={fiscalItemLabels[key] + ' do item ' + (index + 1)}>{itemInput(item, index, key)}</FinanceField>)}</div>
      </details>)}
      <Button type="button" variant="outline" size="sm" disabled={value.items.length >= maxFiscalItems}
        onClick={() => change({ ...value, items: [...value.items, {}] })}>Adicionar item</Button>
    </details>
  </section>;
}
