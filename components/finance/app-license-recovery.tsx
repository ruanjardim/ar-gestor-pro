'use client';

import { Button } from '@/components/ui/button';
import { appRecovery } from '@/lib/app-license';
import type { PreparedFinance } from '@/lib/finance-analytics';
import { ledgerCents, type FinanceSnapshot } from '@/lib/enterprise-finance';
import type { FinanceEditor } from './finance-dialog';
import { centsMoney, FinanceCard, percentLabel } from './finance-ui';

export function AppLicenseRecovery({ data, model, edit }: {
  data: FinanceSnapshot; model: PreparedFinance; edit: (editor: FinanceEditor) => void;
}) {
  const report = appRecovery(data, model.cash, model.titles, model.names);
  const existingPanel = report.linkable.some(entry => ledgerCents(entry.amount) === 15000
    || /\bpainel\b/i.test(entry.description));
  const metrics = [
    ['Investimento registrado', centsMoney(report.investment)],
    ['Receita recebida', centsMoney(report.received)],
    ['Valores a receber', centsMoney(report.pending)],
    ['Custos associados', centsMoney(report.costs)],
    ['Licenças recebidas', String(data.appLicenseCounts?.paid ?? 0)],
    ['Licenças isentas', String(data.appLicenseCounts?.exempt ?? 0)],
    ['Valor recuperado', centsMoney(report.recovered)],
    ['Restante para recuperar', centsMoney(report.remaining)],
    ['Percentual de recuperação', report.percent === null ? '—' : percentLabel(report.percent)],
    ['Resultado acumulado', centsMoney(report.result)],
  ];
  return <FinanceCard title="Aplicativos e licenças" description="Totais acumulados. O resultado considera o investimento e os custos registrados e vinculados.">
    <dl className="finance-detail-grid app-license-metrics">
      {metrics.map(([label, value]) => <div key={label}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}
    </dl>
    {existingPanel && <p className="finance-muted">Há lançamentos que podem corresponder à aquisição do painel. Confira a lista antes de registrar outro.</p>}
    <div className="enterprise-finance-actions">
      <Button variant="outline" disabled={!report.linkable.length} onClick={() => edit({ mode: 'linkAppExpense', candidates: report.linkable })}>
        Vincular lançamento existente
      </Button>
      <Button variant="outline" onClick={() => edit({ mode: 'postMovement', type: 'investment',
        appInvestmentAmount: report.investment || existingPanel ? '' : '150,00' })}>Registrar investimento no painel</Button>
    </div>
  </FinanceCard>;
}
