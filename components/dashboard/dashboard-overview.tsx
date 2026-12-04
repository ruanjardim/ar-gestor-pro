'use client';

import {
  AlarmClock,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Gift,
  MessageCircle,
  Plus,
  Users,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Rectangle, XAxis, YAxis, type BarShapeProps } from 'recharts';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { dashboardFilterLabels, type DashboardBuckets, type DashboardFilter, sumClientAmounts } from '@/lib/dashboard-metrics';
import { firstName } from '@/lib/user-name';

type DashboardClient = {
  id: number;
  name: string;
  dueDate: string;
  amount: number;
  cycleAmount?: number;
};

type DashboardOverviewProps = {
  userName: string;
  organizationName: string;
  clients: DashboardClient[];
  counts: DashboardBuckets<DashboardClient>;
  onOpenClients: (filter: DashboardFilter) => void;
  onNewClient: () => void;
  onOpenDue: () => void;
  onOpenWhatsApp: () => void;
};

const money = (value: number) => new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
}).format(value);

const displayDate = (value: string) => new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: 'short',
}).format(new Date(`${value}T12:00:00`));

const chartConfig = {
  total: { label: 'Clientes' },
} satisfies ChartConfig;

const metrics = [
  { filter: 'all', Icon: Users, tone: 'brand', chartLabel: null },
  { filter: 'late', Icon: AlarmClock, tone: 'danger', chartLabel: 'Vencidos' },
  { filter: 'today', Icon: CalendarDays, tone: 'warning', chartLabel: 'Hoje' },
  { filter: 'next', Icon: CircleDollarSign, tone: 'upcoming', chartLabel: 'Próximos' },
  { filter: 'ok', Icon: CheckCircle2, tone: 'success', chartLabel: 'Em dia' },
  { filter: 'relief', Icon: Gift, tone: 'benefit', chartLabel: 'Benefícios' },
] as const satisfies ReadonlyArray<{ filter: DashboardFilter; Icon: typeof Users; tone: string; chartLabel: string | null }>;

export function DashboardOverview({
  userName,
  organizationName,
  clients,
  counts,
  onOpenClients,
  onNewClient,
  onOpenDue,
  onOpenWhatsApp,
}: DashboardOverviewProps) {
  const greetingName = firstName(userName);
  const chartData = metrics.flatMap(({ filter, tone, chartLabel }) => filter === 'all' ? [] : [{
    status: chartLabel,
    total: counts[filter].length,
    fill: `var(--indicator-${tone})`,
  }]);
  const dueAgenda = [...counts.late, ...counts.today, ...counts.next]
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 6);
  const statusOf = (client: DashboardClient) => counts.late.some(item => item.id === client.id)
    ? 'Vencido'
    : counts.today.some(item => item.id === client.id) ? 'Hoje' : 'Próximo';

  return (
    <>
      <header className="dashboard-welcome">
        <div>
          <span className="dashboard-overline">Visão geral · {organizationName}</span>
          <h1>Olá{greetingName ? `, ${greetingName}` : ''}!</h1>
          <p>Acompanhe os pontos que precisam da sua atenção hoje.</p>
        </div>
        <Button className="dashboard-primary-action" onClick={onNewClient}><Plus />Adicionar cliente</Button>
      </header>

      <section className="metric-grid metric-grid-modern" aria-label="Indicadores da carteira de clientes">
        {metrics.map(({ filter, Icon, tone }) => {
          const list = filter === 'all' ? clients : counts[filter];
          const label = filter === 'all' ? 'Total de clientes' : dashboardFilterLabels[filter];
          const amount = filter === 'late' || filter === 'today' || filter === 'next'
            ? list.reduce((total, client) => total + (client.cycleAmount ?? client.amount), 0) : sumClientAmounts(list);
          return <Button variant="outline" className={`metric-card tone-${tone}`} key={filter} onClick={() => onOpenClients(filter)}>
            <span className="metric-icon" aria-hidden="true"><Icon /></span>
            <span className="metric-copy">
              <span className="metric-label">{label}</span>
              <strong className="metric-value">{list.length}</strong>
              <span className="metric-amount">{money(amount)}</span>
            </span>
            <ChevronRight className="metric-arrow" aria-hidden="true" />
          </Button>;
        })}
      </section>

      <section className="dashboard-insights">
        <Card className="content-card dashboard-chart-card"><CardContent>
          <div className="dashboard-card-heading"><div><span>Carteira de clientes</span><h2>Distribuição por situação</h2></div><small>{clients.length} cliente(s) no total</small></div>
          <ChartContainer config={chartConfig} className="dashboard-status-chart" initialDimension={{ width: 640, height: 270 }}>
            <BarChart accessibilityLayer data={chartData} layout="vertical" margin={{ left: 4, right: 16 }}>
              <CartesianGrid horizontal={false} strokeDasharray="3 3" />
              <YAxis dataKey="status" type="category" tickLine={false} axisLine={false} width={74} />
              <XAxis dataKey="total" type="number" allowDecimals={false} tickLine={false} axisLine={false} />
              <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
              <Bar
                dataKey="total"
                name="Clientes"
                radius={[0, 6, 6, 0]}
                maxBarSize={24}
                shape={(props: BarShapeProps) => <Rectangle {...props} fill={chartData[props.originalDataIndex]?.fill} />}
              />
            </BarChart>
          </ChartContainer>
        </CardContent></Card>

        <Card className="content-card dashboard-agenda-card"><CardContent>
          <div className="dashboard-card-heading"><div><span>Prioridades</span><h2>Agenda de vencimentos</h2></div><Button size="sm" variant="outline" onClick={onOpenDue}>Ver todos</Button></div>
          <div className="dashboard-agenda-list">
            {dueAgenda.length ? dueAgenda.map(client => <button type="button" onClick={onOpenDue} key={client.id}>
              <span className={`agenda-dot agenda-${statusOf(client).toLowerCase()}`} />
              <span><strong>{client.name}</strong><small>{statusOf(client)} · {displayDate(client.dueDate)}</small></span>
              <b>{money(client.cycleAmount ?? client.amount)}</b>
            </button>) : <div className="dashboard-empty"><CheckCircle2 /><strong>Nenhuma pendência próxima</strong><span>Sua agenda está em dia.</span></div>}
          </div>
        </CardContent></Card>
      </section>

      <section className="dashboard-quick-bar" aria-label="Ações rápidas">
        <div><span>Ações rápidas</span><strong>Continue de onde sua operação precisa.</strong></div>
        <div><Button onClick={onNewClient}><Plus />Novo cliente</Button><Button variant="outline" onClick={onOpenDue}><CalendarDays />Vencimentos</Button><Button variant="outline" onClick={onOpenWhatsApp}><MessageCircle />Cobrar pelo WhatsApp</Button></div>
      </section>
    </>
  );
}
