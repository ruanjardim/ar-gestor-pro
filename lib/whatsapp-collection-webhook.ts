import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { getDb, withClientBillingLock } from '@/db';
import {
  messageLogs, whatsappCollectionContacts as contacts, whatsappCollectionMessages as messages, whatsappCollectionSettings as settings,
} from '@/db/schema';
import { revokeCollectionContact } from '@/lib/whatsapp-collection-state';
import { isCollectionOptOut, normalizeCollectionPhone } from '@/lib/whatsapp-collection-rules';

type Sender = { phoneNumberId: string; businessAccountId: string };
type MetaStatus = 'sent' | 'delivered' | 'read' | 'failed';
const waiting = ['sending', 'uncertain', 'accepted', 'scheduled'];
const allowedPrevious: Record<MetaStatus, string[]> = {
  sent: waiting,
  delivered: [...waiting, 'sent', 'failed'],
  read: [...waiting, 'sent', 'failed', 'delivered'],
  failed: [...waiting, 'sent'],
};
const providerId = /^wamid\.[\w.=+-]{1,184}$/;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function eventTime(seconds: unknown) {
  if (typeof seconds !== 'string' || !/^\d{1,11}$/.test(seconds)) return null;
  const date = new Date(Number(seconds) * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

async function senderOrganization(sender: Sender) {
  const [setting] = await getDb().select({ id: settings.organizationId }).from(settings).where(and(
    eq(settings.phoneNumberId, sender.phoneNumberId), eq(settings.businessAccountId, sender.businessAccountId),
  )).limit(1);
  return setting?.id;
}

export async function updateCollectionDelivery(sender: Sender, value: Record<string, unknown>) {
  const id = typeof value.id === 'string' ? value.id : '';
  const state = value.status;
  const at = eventTime(value.timestamp);
  if (!providerId.test(id) || typeof state !== 'string' || !Object.hasOwn(allowedPrevious, state) || !at) return;
  const correlation = typeof value.biz_opaque_callback_data === 'string' && uuid.test(value.biz_opaque_callback_data)
    ? value.biz_opaque_callback_data : null;
  const error = Array.isArray(value.errors) ? (value.errors[0] as { code?: unknown } | undefined)?.code : null;
  const reason = state === 'failed' ? (typeof error === 'number' ? `Falha reportada pela Meta (código ${error}).` : 'Falha de entrega reportada pela Meta.') : '';
  const db = getDb();
  const match = and(eq(messages.phoneNumberId, sender.phoneNumberId), eq(messages.businessAccountId, sender.businessAccountId),
    or(eq(messages.providerMessageId, id), correlation ? and(eq(messages.correlationId, correlation), isNull(messages.providerMessageId)) : undefined));
  const [updated] = await db.update(messages).set({
    state, providerMessageId: id, providerStatusAt: at, updatedAt: new Date().toISOString(), reason,
  }).where(and(match, inArray(messages.state, allowedPrevious[state as MetaStatus]),
    or(isNull(messages.providerStatusAt), lte(messages.providerStatusAt, at))));
  if (updated.affectedRows || correlation) return;
  const organizationId = await senderOrganization(sender);
  if (organizationId === undefined) return;
  await db.update(messageLogs).set({ status: state, error: reason }).where(and(
    eq(messageLogs.organizationId, organizationId), eq(messageLogs.providerMessageId, id),
    inArray(messageLogs.status, allowedPrevious[state as MetaStatus]),
  ));
}

export async function recordCollectionOptOut(sender: Sender, value: Record<string, unknown>) {
  const body = (value.text as { body?: unknown } | null)?.body;
  const at = eventTime(value.timestamp);
  if (value.type !== 'text' || typeof body !== 'string' || !isCollectionOptOut(body) || typeof value.from !== 'string' || !at) return;
  const phone = normalizeCollectionPhone('+' + value.from);
  const organizationId = await senderOrganization(sender);
  if (!phone || organizationId === undefined) return;
  const matching = await getDb().select({ id: contacts.clientId }).from(contacts).where(and(
    eq(contacts.organizationId, organizationId), eq(contacts.phone, phone), isNull(contacts.revokedAt),
  ));
  for (const client of matching) {
    await withClientBillingLock(organizationId, client.id, db => db.transaction(async tx => {
      const [contact] = await tx.select().from(contacts).where(and(
        eq(contacts.organizationId, organizationId), eq(contacts.clientId, client.id),
        eq(contacts.phone, phone), isNull(contacts.revokedAt), lte(contacts.consentAt, at),
      )).limit(1);
      if (contact) await revokeCollectionContact(tx, contact, at, 'Cancelamento solicitado pelo cliente no WhatsApp.', null);
    }));
  }
}
