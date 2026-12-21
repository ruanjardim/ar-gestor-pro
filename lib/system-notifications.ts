export type NotificationDestination =
  | { page: 'pending-billing' }
  | { page: 'dashboard' }
  | { page: 'client'; clientId: number }
  | { page: 'finance'; section: 'payable' | 'receivable' | 'movements' | 'documents'; transactionId?: number };

export const notificationFilters = {
  all: 'Todas', unread: 'Não lidas', receivable: 'Contas a receber', payable: 'Contas a pagar',
  payment: 'Pagamentos confirmados', activity: 'Operações do sistema', upcoming: 'Vencimentos próximos', overdue: 'Em atraso', license: 'Licenças anuais',
} as const;
export type NotificationFilter = keyof typeof notificationFilters;

export type SystemNotification = {
  key: string;
  kind: 'billing' | 'license' | 'receivable' | 'payable' | 'payment' | 'summary' | 'activity';
  tone: 'info' | 'warning' | 'danger' | 'income' | 'expense';
  title: string;
  description: string;
  createdAt: string;
  readAt: string | null;
  destination: NotificationDestination;
};

export type NotificationFeed = {
  items: SystemNotification[];
  unread: number;
  page: number;
  pages: number;
};

export function notificationPath(destination: NotificationDestination) {
  if (destination.page === 'dashboard') return '/dashboard';
  const base = '/dashboard?';
  if (destination.page === 'client') return base + 'cliente=' + destination.clientId;
  if (destination.page === 'finance') {
    return base + 'financeiro=' + destination.section + (destination.transactionId ? '&lancamento=' + destination.transactionId : '');
  }
  return base + 'cobrancas=pendentes';
}

export function parseNotificationPath(path: string): NotificationDestination | null {
  if (path === '/dashboard') return { page: 'dashboard' };
  if (!path.startsWith('/dashboard?')) return null;
  const query = new URLSearchParams(path.slice('/dashboard?'.length));
  const safeId = (value: string | null) => /^([1-9]\d{0,9})$/.test(value ?? '') && Number(value) <= 2_147_483_647 ? Number(value) : undefined;
  const clientId = safeId(query.get('cliente'));
  if (clientId) return { page: 'client', clientId };
  const section = query.get('financeiro');
  if (section === 'payable' || section === 'receivable' || section === 'movements' || section === 'documents') {
    return { page: 'finance', section, transactionId: safeId(query.get('lancamento')) };
  }
  return query.get('cobrancas') === 'pendentes' ? { page: 'pending-billing' } : null;
}
