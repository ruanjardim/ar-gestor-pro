import { financeSections, type FinanceSection } from './enterprise-finance';

export const dashboardPath = '/dashboard';

const viewAccess = {
  dashboard: 'all',
  clients: 'all',
  categories: 'all',
  search: 'all',
  due: 'all',
  notes: 'all',
  reports: 'all',
  charts: 'all',
  reminders: 'all',
  export: 'all',
  whatsapp: 'all',
  messages: 'all',
  pix: 'all',
  finance: 'finance',
  billing: 'all',
  team: 'master',
  organizations: 'platform',
  profile: 'all',
  about: 'all',
} as const;

export type DashboardView = keyof typeof viewAccess;

type DashboardPage = {
  view: DashboardView;
  financeSection: FinanceSection;
  pendingOnly: boolean;
  showNotificationPreferences: boolean;
};

export function canOpenDashboardView(view: DashboardView, user: {
  role: 'master' | 'member';
  platformAdmin: boolean;
  financeAccess: boolean;
}) {
  switch (viewAccess[view]) {
    case 'finance': return user.platformAdmin || user.financeAccess;
    case 'master': return user.role === 'master';
    case 'platform': return user.platformAdmin;
    case 'all': return true;
  }
}

export function dashboardPagePath({ view, financeSection, pendingOnly, showNotificationPreferences }: DashboardPage) {
  if (view === 'dashboard') return dashboardPath;

  const query = new URLSearchParams({ tela: view });
  if (view === 'finance') query.set('secao', financeSection);
  if (view === 'due' && pendingOnly) query.set('secao', 'pendentes');
  if (view === 'profile' && showNotificationPreferences) query.set('secao', 'notificacoes');
  return dashboardPath + '?' + query.toString();
}

export function parseDashboardPage(path: string): DashboardPage | null {
  if (!path.startsWith(dashboardPath + '?')) return null;

  const query = new URLSearchParams(path.slice(dashboardPath.length + 1));
  const view = query.get('tela');
  if (!view || !Object.hasOwn(viewAccess, view)) return null;

  const section = query.get('secao');
  return {
    view: view as DashboardView,
    financeSection: view === 'finance' && section && Object.hasOwn(financeSections, section)
      ? section as FinanceSection
      : 'overview',
    pendingOnly: view === 'due' && section === 'pendentes',
    showNotificationPreferences: view === 'profile' && section === 'notificacoes',
  };
}
