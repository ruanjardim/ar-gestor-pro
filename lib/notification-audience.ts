export type NotificationAudience = 'organization' | 'subscription' | 'finance' | 'master' | 'platform' | 'personal';

type NotificationUser = {
  id: number;
  role: string;
  financeAccess: boolean;
  platformAdmin: boolean;
};

export function sharedNotificationAudiences(user: NotificationUser): NotificationAudience[] {
  const audiences: NotificationAudience[] = ['organization'];
  const finance = user.financeAccess || user.platformAdmin;
  if (finance || user.role === 'master') audiences.push('subscription');
  if (finance) audiences.push('finance');
  if (user.role === 'master') audiences.push('master');
  if (user.platformAdmin) audiences.push('platform');
  return audiences;
}

export function mayReceiveNotification(audience: string, recipientUserId: number | null, user: NotificationUser) {
  if (audience === 'personal') return recipientUserId === user.id;
  return sharedNotificationAudiences(user).some(allowed => allowed === audience);
}
