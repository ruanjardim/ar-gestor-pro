export type NotificationDestination =
  | { page: 'pending-billing' }
  | { page: 'client'; clientId: number };

export type SystemNotification = {
  key: string;
  kind: 'billing' | 'license';
  tone: 'info' | 'warning' | 'danger';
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
