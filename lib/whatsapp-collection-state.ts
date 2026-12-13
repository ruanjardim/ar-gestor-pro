import { and, asc, count, desc, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { clientWhatsappSelection, ensureOperationalNotificationSchema, ensureWhatsAppCollectionSchema, getDb, withClientBillingLock, type Database } from '@/db';
import {
  clients, financialTransactions, messageLogs, operationalNotifications, organizations, subscriptionEvents,
  whatsappCollectionConsents as consents, whatsappCollectionContacts as contacts,
  whatsappCollectionMessages as messages, whatsappCollectionSettings as settings,
} from '@/db/schema';
import { writeAudit, type SessionUser } from '@/lib/auth';
import { addDaysToDateKey, isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { financeSources, ledgerCents, openTitles } from '@/lib/enterprise-finance';
import { loadFinanceLedger, type FinanceTx } from '@/lib/finance-ledger';
import { isOperationalPayment } from '@/lib/operational-payment-outbox';
import { chargeAllowed, isSubscriptionCharge } from '@/lib/subscription-billing';
import { cancelledChargeAction } from '@/lib/subscription-service';
import {
  approvedForRules, collectionStates, collectionTemplates, defaultCollectionRules, normalizeCollectionPhone, parseCollectionRules, type CollectionKind, type CollectionRules,
} from '@/lib/whatsapp-collection-rules';
import { officialWhatsAppCredentials, verifyWhatsAppConnection, WhatsAppCollectionError, whatsappConnectionDigest, whatsappWebhookConfigured } from '@/lib/whatsapp-cloud';

type CollectionDb = Database | FinanceTx;
export type CollectionContact = typeof contacts.$inferSelect;
export type CollectionCharge = { clientId: number; name: string; dueDate: string; cents: number };
const options = (row?: typeof settings.$inferSelect) => {
  if (!row) return { rules: defaultCollectionRules, approved: [] as CollectionKind[] };
  const stored = JSON.parse(row.approvedTemplates) as CollectionKind[];
  return {
    rules: parseCollectionRules(JSON.parse(row.rules)) ?? defaultCollectionRules,
    approved: Array.isArray(stored) ? stored.filter(kind => Object.hasOwn(collectionTemplates, kind)) : [],
  };
};

export async function requireCollectionSchema() {
  if (!await ensureWhatsAppCollectionSchema()) throw new WhatsAppCollectionError('A Central de Cobranças está temporariamente indisponível.', 503);
}

export async function collectionContext(organizationId: number, db: Database = getDb()) {
  const [[row], credentials] = await Promise.all([
    db.select().from(settings).where(eq(settings.organizationId, organizationId)).limit(1),
    officialWhatsAppCredentials(organizationId, db),
  ]);
  const webhook = whatsappWebhookConfigured();
  const verified = Boolean(credentials && webhook && row?.connectionDigest === whatsappConnectionDigest(credentials));
  return { row, credentials: verified ? credentials : null, configured: Boolean(credentials), webhook, ...options(row) };
}

export async function saveCollectionRules(user: SessionUser, rules: CollectionRules, enabled: boolean) {
  const context = await collectionContext(user.organizationId);
  await getDb().transaction(async tx => {
    const [tenant] = await tx.select({ status: organizations.status }).from(organizations).where(eq(organizations.id, user.organizationId)).for('update');
    const [current] = await tx.select().from(settings).where(eq(settings.organizationId, user.organizationId)).limit(1);
    const { approved } = options(current);
    if (enabled && (tenant?.status !== 'active' || !context.credentials
      || current?.connectionDigest !== whatsappConnectionDigest(context.credentials) || !approvedForRules(rules, approved))) {
      throw new WhatsAppCollectionError('Verifique a conexão e a aprovação dos modelos das regras ativas antes de ativar.');
    }
    const at = new Date().toISOString();
    const update = { enabled, enabledAt: enabled ? current?.enabled && current.enabledAt ? current.enabledAt : at : null, rules: JSON.stringify(rules) };
    await tx.insert(settings).values({ organizationId: user.organizationId, approvedTemplates: '[]', ...update }).onDuplicateKeyUpdate({ set: update });
    if (!enabled) await cancelScheduled(tx, user.organizationId, undefined, 'Automação pausada.', true);
    await writeAudit(user, 'whatsapp_collection_rules', 'whatsapp', undefined, JSON.stringify({ enabled, rules }), tx);
  });
}

export async function checkCollectionConnection(user: SessionUser) {
  const credentials = await officialWhatsAppCredentials(user.organizationId);
  if (!credentials || !whatsappWebhookConfigured()) throw new WhatsAppCollectionError('Configure as credenciais e a assinatura do webhook no servidor.');
  const verification = await verifyWhatsAppConnection(credentials);
  const at = new Date().toISOString();
  const digest = whatsappConnectionDigest(credentials);
  try {
    await getDb().transaction(async tx => {
      await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, user.organizationId)).for('update');
      const [current] = await tx.select().from(settings).where(eq(settings.organizationId, user.organizationId)).limit(1);
      const { rules } = options(current);
      const enabled = Boolean(current?.enabled && current.connectionDigest === digest && approvedForRules(rules, verification.approvedTemplates));
      const update = {
        enabled, enabledAt: enabled ? current?.enabledAt ?? at : null, verifiedAt: at,
        phoneNumberId: credentials.phoneNumberId, businessAccountId: credentials.businessAccountId,
        connectionDigest: digest, approvedTemplates: JSON.stringify(verification.approvedTemplates), displayPhone: verification.displayPhone,
      };
      if (current) await tx.update(settings).set(update).where(eq(settings.organizationId, user.organizationId));
      else await tx.insert(settings).values({ organizationId: user.organizationId, rules: JSON.stringify(rules), ...update });
      if (!enabled) await cancelScheduled(tx, user.organizationId, undefined, 'A configuração da Meta precisa ser ativada novamente.', true);
      await writeAudit(user, 'whatsapp_collection_verify', 'whatsapp', undefined, '', tx);
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'cause' in error
      && (error.cause as { code?: string } | null)?.code === 'ER_DUP_ENTRY') {
      throw new WhatsAppCollectionError('Este número comercial já está vinculado a outra empresa.');
    }
    throw error;
  }
}

export function activeCollectionContact(contact: CollectionContact | undefined, whatsapp: string) {
  return contact && !contact.revokedAt && normalizeCollectionPhone(whatsapp) === contact.phone ? contact : null;
}

export function cancelScheduled(db: CollectionDb, organizationId: number, clientId: number | undefined, reason: string, automaticOnly = false) {
  return db.update(messages).set({ state: 'canceled', reason, updatedAt: new Date().toISOString() }).where(and(
    eq(messages.organizationId, organizationId), eq(messages.state, 'scheduled'),
    clientId === undefined ? undefined : eq(messages.clientId, clientId),
    automaticOnly ? isNull(messages.requestedBy) : undefined,
  ));
}

export async function collectionClient(db: CollectionDb, organizationId: number, clientId: number) {
  const whatsapp = await clientWhatsappSelection();
  const [client] = await db.select({ id: clients.id, name: clients.name, whatsapp }).from(clients)
    .where(and(eq(clients.organizationId, organizationId), eq(clients.id, clientId))).limit(1);
  if (!client) throw new WhatsAppCollectionError('Cliente não encontrado.', 404);
  const [contact] = await db.select().from(contacts)
    .where(and(eq(contacts.organizationId, organizationId), eq(contacts.clientId, clientId))).limit(1);
  return { client, contact, authorized: activeCollectionContact(contact, client.whatsapp) };
}

export async function changeCollectionContact(
  user: SessionUser, clientId: number, operation: 'grant' | 'revoke' | 'automatic',
  phone: string, evidence: string, automatic: boolean,
) {
  await withClientBillingLock(user.organizationId, clientId, db => db.transaction(async tx => {
    const { client, contact, authorized } = await collectionClient(tx, user.organizationId, clientId);
    const at = new Date().toISOString();
    if (operation === 'revoke') {
      if (contact && !contact.revokedAt) await revokeCollectionContact(tx, contact, at, evidence || 'Revogação registrada no cadastro.', user.id);
      return;
    }
    const normalized = normalizeCollectionPhone(client.whatsapp);
    if (!normalized || normalizeCollectionPhone(phone) !== normalized) {
      throw new WhatsAppCollectionError('Salve um número de WhatsApp válido neste cadastro antes de alterar a autorização.');
    }
    if (!authorized && operation !== 'grant') throw new WhatsAppCollectionError('Registre a autorização do cliente para este número.');
    if (!authorized && evidence.trim().length < 4) throw new WhatsAppCollectionError('Informe como o cliente autorizou estes avisos.', 400);
    if (!authorized && contact && !contact.revokedAt) {
      await revokeCollectionContact(tx, contact, at, 'WhatsApp alterado no cadastro.', user.id);
    }
    const changes = {
      phone: normalized, automatic, automaticSince: automatic ? authorized?.automaticSince ?? at : null,
      consentAt: authorized?.consentAt ?? at, revokedAt: null,
    };
    await tx.insert(contacts).values({ organizationId: user.organizationId, clientId, ...changes }).onDuplicateKeyUpdate({ set: changes });
    if (!authorized) await recordConsentEvent(tx, user, clientId, normalized, evidence.trim(), at);
    if (!automatic) await cancelScheduled(tx, user.organizationId, clientId, 'Cobrança automática desligada no cadastro.', true);
    await writeAudit(user, `whatsapp_collection_${operation}`, 'client', clientId, automatic ? 'Cobrança automática ativa.' : '', tx);
  }));
}

function recordConsentEvent(db: FinanceTx, user: SessionUser, clientId: number, phone: string, evidence: string, at: string) {
  return db.insert(consents).values({
    organizationId: user.organizationId, clientId, phone, action: 'granted', actorId: user.id, evidence, recordedAt: at,
  });
}

export async function initialCollectionConsent(db: FinanceTx, user: SessionUser, clientId: number, phone: string, evidence: string, automatic: boolean, at: string) {
  await db.insert(contacts).values({
    organizationId: user.organizationId, clientId, phone, automatic, automaticSince: automatic ? at : null, consentAt: at,
  });
  await recordConsentEvent(db, user, clientId, phone, evidence, at);
}

export async function revokeChangedCollectionPhone(db: FinanceTx, organizationId: number, clientId: number, phone: string, at: string, actorId: number) {
  const [contact] = await db.select().from(contacts).where(and(
    eq(contacts.organizationId, organizationId), eq(contacts.clientId, clientId), isNull(contacts.revokedAt),
  )).limit(1);
  if (contact && contact.phone !== normalizeCollectionPhone(phone)) {
    await revokeCollectionContact(db, contact, at, 'WhatsApp alterado no cadastro.', actorId);
  }
}

export async function revokeCollectionContact(db: FinanceTx, contact: CollectionContact, at: string, evidence: string, actorId: number | null) {
  const [changed] = await db.update(contacts).set({ revokedAt: at, automatic: false, automaticSince: null }).where(and(
    eq(contacts.organizationId, contact.organizationId), eq(contacts.clientId, contact.clientId), eq(contacts.consentAt, contact.consentAt), isNull(contacts.revokedAt),
  ));
  if (changed.affectedRows === 0) return;
  await db.insert(consents).values({
    organizationId: contact.organizationId, clientId: contact.clientId, phone: contact.phone, action: 'revoked',
    evidence, actorId, recordedAt: at,
  });
  await cancelScheduled(db, contact.organizationId, contact.clientId, 'Autorização revogada.');
}

export async function openCollectionCharges(organizationId: number, today: string, db: CollectionDb, clientId?: number) {
  const snapshot = await loadFinanceLedger(organizationId, today, db, clientId);
  const eligible = new Map(snapshot.clientRows.filter(client => chargeAllowed(client, snapshot.billing.periods.get(client.id) ?? [], today))
    .map(client => [client.id, client]));
  const charges = new Map<number, CollectionCharge>();
  for (const title of openTitles(snapshot.entries, snapshot.subscriptionDues, today, new Map())) {
    const client = title.clientId ? eligible.get(title.clientId) : undefined;
    if (!client || title.openCents <= 0 || title.dueDate !== client.dueDate
      || title.entry && (title.entry.type !== 'income' || !isSubscriptionCharge(title.entry))) continue;
    charges.set(client.id, { clientId: client.id, name: client.name, dueDate: title.dueDate, cents: title.openCents });
  }
  return [...charges.values()];
}

function paymentRows(db: CollectionDb, organizationId: number, since: string, limit: number, pendingOnly = false) {
  return db.select({
    id: financialTransactions.id, name: clients.name, whatsapp: clients.whatsapp, clientId: clients.id,
    entry: financialTransactions, recordedAt: operationalNotifications.createdAt, event: subscriptionEvents,
  }).from(operationalNotifications).innerJoin(financialTransactions, and(
    eq(financialTransactions.organizationId, organizationId),
    eq(operationalNotifications.eventKey, sql<string>`CONCAT('payment:', ${financialTransactions.id})`),
  )).innerJoin(clients, and(eq(clients.organizationId, organizationId), eq(clients.id, financialTransactions.clientId)))
    .leftJoin(subscriptionEvents, and(eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clients.id),
      eq(subscriptionEvents.financialTransactionId, financialTransactions.id)))
    .leftJoin(messages, and(eq(messages.organizationId, organizationId), eq(messages.eventKey, operationalNotifications.eventKey)))
    .leftJoin(contacts, and(eq(contacts.organizationId, organizationId), eq(contacts.clientId, clients.id)))
    .where(and(eq(operationalNotifications.organizationId, organizationId), eq(operationalNotifications.kind, 'payment'),
      eq(financialTransactions.type, 'income'), eq(financialTransactions.status, 'realized'), gte(operationalNotifications.createdAt, since),
      sql`NOT EXISTS (SELECT 1 FROM finance_entry_details reversal WHERE reversal.organization_id = ${organizationId} AND reversal.reverses_id = ${financialTransactions.id})`,
      ne(financialTransactions.source, financeSources.transferIn), pendingOnly ? and(
        or(isNull(messages.id), eq(messages.state, 'scheduled')), eq(contacts.automatic, true),
        isNull(contacts.revokedAt), gte(operationalNotifications.createdAt, contacts.automaticSince),
      ) : undefined))
    .orderBy(pendingOnly ? asc(operationalNotifications.createdAt) : desc(operationalNotifications.createdAt), asc(financialTransactions.id)).limit(limit);
}

export function collectionPayments(db: CollectionDb, organizationId: number, since: string, limit: number, pendingOnly = false) {
  return paymentRows(db, organizationId, since, limit, pendingOnly)
    .then(rows => rows.filter(row => isOperationalPayment(row.entry) && row.event?.action !== cancelledChargeAction
      && (!pendingOnly || ![financeSources.efiPix, financeSources.efiPixUnallocated].some(source => source === row.entry.source))));
}

export function realizedRenewal(event: typeof subscriptionEvents.$inferSelect | null) {
  if (!event || !['renew', 'advance'].includes(event.action) || event.coverageKind !== 'paid') return null;
  const before = JSON.parse(event.beforeState) as { dueDate?: string };
  const after = JSON.parse(event.afterState) as { dueDate?: string };
  return after.dueDate && after.dueDate !== before.dueDate && isDateKey(after.dueDate) ? after.dueDate : null;
}

const historyProjection = {
  id: messages.id, clientId: messages.clientId, kind: messages.kind, dueDate: messages.dueDate, state: messages.state,
  scheduledFor: messages.scheduledFor, nextAttemptAt: messages.nextAttemptAt,
  amountCents: messages.amountCents, reason: messages.reason, updatedAt: messages.updatedAt,
};

const historyPageSize = 15;
const clientPageSize = 20;

export async function collectionSummary(organizationId: number, page = 1, filter = '') {
  await requireCollectionSchema();
  if (!await ensureOperationalNotificationSchema()) throw new WhatsAppCollectionError('O histórico financeiro está indisponível.', 503);
  const db = getDb();
  const today = saoPauloDateKey();
  const states = filter === 'sent' ? ['sent', 'delivered', 'read'] : filter === 'delivered' ? ['delivered', 'read']
    : Object.hasOwn(collectionStates, filter) && filter !== 'scheduled' ? [filter] : null;
  const [context, charges, totals, upcoming, history, payments] = await Promise.all([
    collectionContext(organizationId, db), openCollectionCharges(organizationId, today, db),
    db.select({ state: messages.state, total: count() }).from(messages).where(eq(messages.organizationId, organizationId)).groupBy(messages.state),
    db.select({ ...historyProjection, name: clients.name }).from(messages).leftJoin(clients, and(eq(clients.organizationId, organizationId), eq(clients.id, messages.clientId)))
      .where(and(eq(messages.organizationId, organizationId), eq(messages.state, 'scheduled')))
      .orderBy(asc(messages.scheduledFor), asc(messages.id)).limit(100),
    db.select({ ...historyProjection, name: clients.name }).from(messages).leftJoin(clients, and(eq(clients.organizationId, organizationId), eq(clients.id, messages.clientId)))
      .where(and(eq(messages.organizationId, organizationId), states ? inArray(messages.state, states) : ne(messages.state, 'scheduled')))
      .orderBy(desc(messages.updatedAt), desc(messages.id)).limit(historyPageSize).offset((page - 1) * historyPageSize),
    collectionPayments(db, organizationId, new Date(Date.now() - 7 * 86_400_000).toISOString(), 100),
  ]);
  return {
    settings: { rules: context.rules, enabled: Boolean(context.row?.enabled), approved: context.approved,
      configured: context.configured, verified: Boolean(context.credentials), webhook: context.webhook,
      displayPhone: context.row?.displayPhone, verifiedAt: context.row?.verifiedAt, lastJobAt: context.row?.lastJobAt },
    totals: Object.fromEntries(totals.map(row => [row.state, row.total])),
    historyPages: Math.max(1, Math.ceil(totals.filter(row => states ? states.includes(row.state) : row.state !== 'scheduled')
      .reduce((sum, row) => sum + row.total, 0) / historyPageSize)),
    near: charges.filter(charge => charge.dueDate >= today && charge.dueDate <= addDaysToDateKey(today, 7)),
    overdue: charges.filter(charge => charge.dueDate < today),
    payments: payments.map(payment => ({ id: payment.id, clientId: payment.clientId, name: payment.name,
      cents: ledgerCents(payment.entry.amount), recordedAt: payment.recordedAt })),
    upcoming, history,
  };
}

export async function collectionClientSummary(organizationId: number, clientId: number, page = 1) {
  await requireCollectionSchema();
  const db = getDb();
  const scope = and(eq(messages.organizationId, organizationId), eq(messages.clientId, clientId));
  const [{ client, contact, authorized }, history, [total], consentHistory, previous] = await Promise.all([
    collectionClient(db, organizationId, clientId),
    db.select(historyProjection).from(messages).where(scope)
      .orderBy(desc(messages.id)).limit(clientPageSize).offset((page - 1) * clientPageSize),
    db.select({ total: count() }).from(messages).where(scope),
    db.select({ id: consents.id, action: consents.action, evidence: consents.evidence, recordedAt: consents.recordedAt })
      .from(consents).where(and(eq(consents.organizationId, organizationId), eq(consents.clientId, clientId))).orderBy(desc(consents.id)).limit(20),
    page === 1 ? db.select({ id: messageLogs.id, kind: messageLogs.kind, state: messageLogs.status, updatedAt: messageLogs.createdAt }).from(messageLogs)
      .where(and(eq(messageLogs.organizationId, organizationId), eq(messageLogs.clientId, clientId)))
      .orderBy(desc(messageLogs.id)).limit(40) : [],
  ]);
  return {
    phone: client.whatsapp, normalized: normalizeCollectionPhone(client.whatsapp), authorized: Boolean(authorized),
    automatic: Boolean(authorized?.automatic), consentAt: authorized?.consentAt, revokedAt: contact?.revokedAt,
    history, consentHistory, previous, historyPages: Math.max(1, Math.ceil((total?.total ?? 0) / clientPageSize)),
  };
}
