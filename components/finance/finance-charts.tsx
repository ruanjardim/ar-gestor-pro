'use client';

import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts';
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { Input } from '@/components/ui/input';
import { addMonthsToDateKey, isDateKey } from '@/lib/business-date';
import { businessIntelligence, type PreparedFinance } from '@/lib/finance-analytics';
import { financePercentChange } from '@/lib/finance-comparison';
import type { FinanceSnapshot } from '@/lib/enterprise-finance';
import { centsMoney, dateLabel, EmptyFinance, FinanceCard, FinanceField, monthLabel, percentLabel } from './finance-ui';

type SeriesRow = { name: string; [key: string]: string | number | null };
type Series = { key: string; label: string; color: string };
const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const primary = 'var(--chart-primary)';
const success = 'var(--indicator-success)';
const danger = 'var(--indicator-danger)';
const neutral = 'var(--indicator-benefit)';

export function FinanceChart({ title, description, data, series, variant = 'bar', unit = 'money' }: {
  title: string; description?: string; data: SeriesRow[]; series: Series[]; variant?: 'line' | 'bar'; unit?: 'money' | 'number';
}) {
  const config: ChartConfig = Object.fromEntries(series.map(row => [row.key, { label: row.label, color: row.color }]));
  const format = (value: number) => unit === 'money' ? centsMoney(value) : value.toLocaleString('pt-BR');
  const Chart = variant === 'bar' ? BarChart : LineChart;
  return <FinanceCard title={title} description={description}>
    {data.length ? <>
      <ChartContainer config={config} className="finance-chart" initialDimension={{ width: 420, height: 240 }}>
        <Chart accessibilityLayer data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)"/>
          <XAxis dataKey="name" tickLine={false} axisLine={false} minTickGap={14} tickFormatter={label => String(label).length > 22 ? String(label).slice(0, 20) + '…' : label}/>
          <YAxis tickLine={false} axisLine={false} width={unit === 'money' ? 68 : 40} allowDecimals={unit === 'money'}
            tickFormatter={(value: number) => unit === 'money' ? 'R$ ' + compact.format(value / 100) : compact.format(value)}/>
          {series.length > 1 && <ChartLegend content={<ChartLegendContent/>}/>}
          <ChartTooltip cursor={false} content={<ChartTooltipContent formatter={(value, key) => <>
            <span>{config[String(key)]?.label}</span><strong>{format(Number(value))}</strong>
          </>}/>}/>
          {series.map(row => variant === 'bar'
            ? <Bar key={row.key} dataKey={row.key} fill={'var(--color-' + row.key + ')'} maxBarSize={32} isAnimationActive={false}/>
            : <Line key={row.key} dataKey={row.key} stroke={'var(--color-' + row.key + ')'} strokeWidth={2} dot={{ r: 3 }}
              activeDot={{ r: 5 }} isAnimationActive={false}/>)}
        </Chart>
      </ChartContainer>
      <details className="finance-chart-data">
        <summary>Ver dados do gráfico</summary>
        <ul>{data.map(row => <li key={row.name}><strong>{row.name}</strong> <span>{series.map(item =>
          item.label + ' ' + (typeof row[item.key] === 'number' ? format(row[item.key] as number) : '—')).join(' · ')}</span></li>)}</ul>
      </details>
    </> : <EmptyFinance>Sem dados disponíveis para os filtros selecionados.</EmptyFinance>}
  </FinanceCard>;
}

export function FinanceComparisonChart({ current, previous, description }: {
  current: { income: number; expense: number; cost: number; investment: number };
  previous: { income: number; expense: number; cost: number; investment: number };
  description: string;
}) {
  const rows = [
    { name: 'Receitas', current: current.income, previous: previous.income },
    { name: 'Custos e despesas', current: current.expense + current.cost, previous: previous.expense + previous.cost },
    { name: 'Investimentos', current: current.investment, previous: previous.investment },
  ];
  return <div>
    <FinanceChart title="Movimentação realizada por período" description={description} data={rows}
      series={[{ key: 'current', label: 'Período selecionado', color: primary }, { key: 'previous', label: 'Período anterior', color: neutral }]}/>
    <dl className="finance-comparison-values">{rows.map(row => {
      const change = financePercentChange(row.current, row.previous);
      return <div key={row.name}><dt>{row.name}</dt><dd>
        <strong>{centsMoney(row.current)}</strong><span>Anterior {centsMoney(row.previous)}</span>
        {change !== null && <small>{change > 0 ? 'Aumento' : change < 0 ? 'Redução' : 'Estável'} · {percentLabel(Math.abs(change))}</small>}
      </dd></div>;
    })}</dl>
  </div>;
}

export function BusinessIntelligence({ data, model }: { data: FinanceSnapshot; model: PreparedFinance }) {
  const currentMonth = data.today.slice(0, 7) + '-01';
  const [from, setFrom] = useState(addMonthsToDateKey(currentMonth, -11).slice(0, 7));
  const [until, setUntil] = useState(currentMonth.slice(0, 7));
  const [category, setCategory] = useState('');
  const [center, setCenter] = useState('');
  const start = from + '-01';
  const last = until + '-01';
  const valid = isDateKey(start) && isDateKey(last) && start <= last && last < addMonthsToDateKey(start, 36);
  const legacyCategories = [...new Set(data.entries.filter(entry => !entry.details?.categoryId).map(entry => entry.category))];
  if (data.subscriptionDues.length && !legacyCategories.includes('Mensalidade de cliente')) legacyCategories.push('Mensalidade de cliente');
  legacyCategories.sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const report = valid ? businessIntelligence(data, model, start, addMonthsToDateKey(last, 1), category, center) : null;
  const months = report?.periods.map(row => ({ ...row, name: monthLabel(row.start) })) ?? [];
  const income = { key: 'income', label: 'Receitas', color: success };
  const expenses = { key: 'expense', label: 'Custos e despesas', color: danger };
  const hasForecast = months.some(row => row.expectedReceipts > 0);
  const hasOverdueHistory = months.some(row => row.overdue !== null);
  const aging = report?.aging ?? [];
  return <>
    <div className="enterprise-finance-filters">
      <FinanceField label="Empresa"><Input value={data.organizationName} readOnly/></FinanceField>
      <FinanceField label="Mês inicial"><Input type="month" value={from} onChange={event => setFrom(event.target.value)}/></FinanceField>
      <FinanceField label="Mês final"><Input type="month" value={until} onChange={event => setUntil(event.target.value)}/></FinanceField>
      <FinanceField label="Categoria"><select value={category} onChange={event => setCategory(event.target.value)}><option value="">Todas</option>
        {data.classifications.filter(row => row.kind === 'category').map(row => <option key={row.id} value={'id:' + row.id}>{row.name}</option>)}
        {legacyCategories.map(name => <option key={name} value={'label:' + name}>{name}</option>)}
      </select></FinanceField>
      <FinanceField label="Centro de custo"><select value={center} onChange={event => setCenter(event.target.value)}><option value="">Todos</option>
        {data.classifications.filter(row => row.kind === 'cost_center').map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></FinanceField>
    </div>
    {!report ? <p className="finance-error" role="alert">Selecione um intervalo válido de até 36 meses.</p> : <div className="finance-bi-grid">
      <FinanceChart title="Evolução mensal das receitas" data={report.hasIncome ? months : []} series={[income]} variant="line"/>
      <FinanceChart title="Evolução mensal das despesas" data={report.hasExpenses ? months : []} series={[expenses]} variant="line"/>
      <FinanceChart title="Receitas versus despesas" data={report.hasIncome || report.hasExpenses ? months : []} series={[income, expenses]}/>
      <FinanceChart title="Fluxo de caixa acumulado" data={report.hasCash ? months : []}
        series={[{ key: 'balance', label: 'Saldo realizado', color: primary }]} variant="line"/>
      <FinanceChart title="Despesas por categoria" data={report.categoryTotals} series={[{ key: 'cents', label: 'Despesas', color: danger }]}/>
      <FinanceChart title="Despesas por centro de custo" data={report.centerTotals} series={[{ key: 'cents', label: 'Despesas', color: danger }]}/>
      <FinanceChart title="Evolução da inadimplência" description="Saldos vencidos dos títulos que têm emissão e histórico registrados."
        data={hasOverdueHistory ? months : []} series={[{ key: 'overdue', label: 'Saldo vencido', color: danger }]} variant="line"/>
      <FinanceChart title="Crescimento da carteira de clientes" description="Novos cadastros com data registrada, para toda a empresa."
        data={report.hasEnrollment ? months : []} series={[{ key: 'clients', label: 'Novos clientes', color: primary }]} unit="number"/>
      <FinanceChart title="Previsão de recebimentos" description="Títulos em aberto por vencimento. Os atrasados entram no mês atual."
        data={hasForecast ? months : []} series={[{ key: 'expectedReceipts', label: 'Recebimentos previstos', color: success }]}/>
      <FinanceChart title="Envelhecimento das dívidas" description={'Saldo de contas a receber em ' + dateLabel(data.today) + ', por tempo de atraso.'}
        data={aging.some(row => row.cents > 0) ? aging : []} series={[{ key: 'cents', label: 'Saldo a receber', color: neutral }]}/>
      <FinanceChart title="Resultado mensal" description="Receitas menos custos e despesas realizados."
        data={report.hasIncome || report.hasExpenses ? months : []} series={[{ key: 'result', label: 'Resultado operacional', color: primary }]}/>
    </div>}
  </>;
}

export function PortfolioChart({ counts }: { counts: Array<{ name: string; total: number }> }) {
  return <FinanceChart title="Carteira de clientes por situação" unit="number" data={counts.some(row => row.total > 0) ? counts : []}
    series={[{ key: 'total', label: 'Clientes', color: primary }]}/>;
}
