import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { ensureAppLicenseSchema, ensureClientDevicesSchema, ensureEnterpriseFinanceSchema, ensureFinanceDocumentSchema, ensureFinancialPlanningSchema, ensureOperationalNotificationSchema, ensureSubscriptionBillingSchema, withBillingPushJobLock, type Database } from '@/db';
import {
  auditLogs, billingPushSubscriptions as subscriptions, categories, clientDevices, clients, clientSubscriptions, deviceAppLicenses,
  financeClassifications, financeDocumentDetails, financeEntryDetails, financeReceipts, financialTransactions as ledger,
  operationalNotifications as notifications, operationalPaymentOutbox as payments, operationalPushDeliveries as deliveries, organizations, users,
} from '@/db/schema';
import { billingLocalTime } from '@/lib/billing-alerts';
import { scheduledReminder } from '@/lib/operational-reminder-schedule';
import { BillingPushError } from '@/lib/billing-push';
import { billingVapidDetails, pushErrorReason, pushErrorStatus, sendBillingPush } from '@/lib/billing-push-transport';
import { isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { allocationSign, cashDate, financeSources, isReceivable, ledgerCents, openTitles } from '@/lib/enterprise-finance';
import { loadFinanceLedger, type FinanceTx } from '@/lib/finance-ledger';
import { mayReceiveNotification } from '@/lib/notification-audience';
import { activityNotice, pendingOperationalActivities } from '@/lib/operational-activity-queue';
import { isOperationalPayment } from '@/lib/operational-payment-outbox';
import { noticeDate, noticeMoney, operationalSummary, publicNotificationText, reminderNotice, type NoticeDraft, type OutstandingNotice } from '@/lib/operational-notification-rules';
import { paymentMethods, isSubscriptionCharge, chargeAllowed } from '@/lib/subscription-billing';
import { notificationPath } from '@/lib/system-notifications';

const dayMs = 86_400_000;
const expires = (now: Date, ms: number) => new Date(now.getTime() + ms).toISOString();
const paymentLabel = (value?: string | null) => value && Object.hasOwn(paymentMethods, value)
  ? paymentMethods[value as keyof typeof paymentMethods] : value ?? '';
const compact = (value: string, size: number) => value.replace(/\s+/g, ' ').trim().slice(0, size);
const deviceOwner = { id: users.id, role: users.role, financeAccess: users.financeAccess, platformAdmin: users.isPlatformAdmin };
const isDueReminder = (kind: string) => kind === 'receivable' || kind === 'payable';

async function outstandingNotices(db: Database, organizationId: number, day: string) {
  return db.transaction(async tx => {
    const [snapshot, classificationRows, customers, licenses, documents] = await Promise.all([
      loadFinanceLedger(organizationId, day, tx),
      tx.select({ id: financeClassifications.id, name: financeClassifications.name }).from(financeClassifications)
        .where(eq(financeClassifications.organizationId, organizationId)),
      tx.select({ id: clients.id, category: categories.name, plan: clientSubscriptions.planName }).from(clients)
        .leftJoin(categories, and(eq(categories.id, clients.categoryId), eq(categories.organizationId, organizationId)))
        .leftJoin(clientSubscriptions, and(eq(clientSubscriptions.clientId, clients.id), eq(clientSubscriptions.organizationId, organizationId)))
        .where(eq(clients.organizationId, organizationId)),
      tx.select({ titleId: deviceAppLicenses.titleId, app: deviceAppLicenses.app, tv: clientDevices.tv, location: clientDevices.location,
        method: deviceAppLicenses.paymentMethod }).from(deviceAppLicenses)
        .leftJoin(clientDevices, and(eq(clientDevices.id, deviceAppLicenses.deviceId), eq(clientDevices.organizationId, organizationId)))
        .where(eq(deviceAppLicenses.organizationId, organizationId)),
      tx.select({ id: financeReceipts.transactionId, data: financeDocumentDetails.reviewedFields })
        .from(financeDocumentDetails).innerJoin(financeReceipts, and(eq(financeDocumentDetails.receiptId, financeReceipts.id),
          eq(financeReceipts.organizationId, organizationId))).where(eq(financeDocumentDetails.organizationId, organizationId)),
    ]);
    const names = new Map(classificationRows.map(row => [row.id, row.name]));
    const byClient = new Map(customers.map(row => [row.id, row]));
    const clientState = new Map(snapshot.clientRows.map(row => [row.id, row]));
    const byLicense = new Map(licenses.filter(row => row.titleId).map(row => [row.titleId!, row]));
    const methods = new Map<number, Set<string>>();
    for (const document of documents) {
      const method = (JSON.parse(document.data) as { method?: string }).method?.trim();
      if (method) {
        const values = methods.get(document.id) ?? new Set<string>();
        values.add(method);
        methods.set(document.id, values);
      }
    }
    return openTitles(snapshot.entries, snapshot.subscriptionDues, day, names).flatMap((row): OutstandingNotice[] => {
      if (row.openCents <= 0 || row.receipt || row.entry?.covered || row.status === 'cancelled') return [];
      const entry = row.entry;
      const receivable = isReceivable(row);
      const direction = receivable ? 'receivable' : 'payable';
      const license = entry ? byLicense.get(entry.id) : undefined;
      const subscription = row.subscription && row.clientId !== null;
      const billingClient = row.clientId ? clientState.get(row.clientId) : undefined;
      if (subscription && (!billingClient || !chargeAllowed({ ...billingClient, dueDate: row.dueDate }, [], day))) return [];
      const customer = row.clientId ? byClient.get(row.clientId) : undefined;
      const method = entry ? methods.get(entry.id) : undefined;
      const category = subscription ? customer?.plan || customer?.category || entry?.category || 'Assinatura'
        : entry ? names.get(entry.details?.categoryId ?? 0) || entry.category : '';
      const counterparty = license ? [row.counterparty, license.tv, license.location].filter(Boolean).join(' · ') : row.counterparty ?? '';
      return [{
        key: subscription ? 'customer:' + row.clientId + (entry ? ':title:' + entry.id : '') : 'title:' + row.id,
        direction, name: license ? license.app : subscription ? row.counterparty || row.description : row.description,
        counterparty, category, method: paymentLabel(license?.method) || (method?.size === 1 ? paymentLabel([...method][0]) : ''),
        cents: row.openCents, due: row.dueDate, clientId: row.clientId, license: Boolean(license) || entry?.source === financeSources.appLicense,
        registeredAt: subscription ? billingClient?.createdAt : entry?.createdAt,
        destination: subscription ? { page: 'client', clientId: row.clientId! }
          : { page: 'finance', section: direction, transactionId: entry?.id },
      }];
    });
  });
}

async function activeDevices(tx: FinanceTx, organizationId: number) {
  return tx.select({ id: subscriptions.id, owner: deviceOwner }).from(subscriptions)
    .innerJoin(users, and(eq(users.id, subscriptions.userId), eq(users.organizationId, organizationId)))
    .where(and(eq(subscriptions.organizationId, organizationId), isNull(subscriptions.revokedAt), eq(users.status, 'active')));
}

async function publish(tx: FinanceTx, organizationId: number, drafts: NoticeDraft[], now: Date, until: string) {
  if (!drafts.length) return 0;
  const devices = await activeDevices(tx, organizationId);
  const iso = now.toISOString();
  for (let index = 0; index < drafts.length; index += 100) {
    const slice = drafts.slice(index, index + 100);
    await tx.insert(notifications).values(slice.map(draft => ({
      ...draft, organizationId, description: compact(draft.description, 1400), createdAt: iso, expiresAt: draft.kind === 'summary' ? null : until,
    }))).onDuplicateKeyUpdate({ set: { id: sql`id` } });
    if (!devices.length) continue;
    const rows = await tx.select({
      id: notifications.id, audience: notifications.audience, recipientUserId: notifications.recipientUserId,
    }).from(notifications).where(and(
      eq(notifications.organizationId, organizationId), eq(notifications.createdAt, iso),
      inArray(notifications.eventKey, slice.filter(draft => draft.kind !== 'summary').map(draft => draft.eventKey)),
    ));
    const work = rows.flatMap(row => devices.filter(device => mayReceiveNotification(row.audience, row.recipientUserId, device.owner)).map(device => ({
      notificationId: row.id, subscriptionId: device.id, nextAttemptAt: iso,
    })));
    for (let offset = 0; offset < work.length; offset += 400) {
      await tx.insert(deliveries).values(work.slice(offset, offset + 400)).onDuplicateKeyUpdate({ set: { id: sql`id` } });
    }
  }
  return drafts.length;
}

async function enqueueActivities(db: Database, now: Date, organizationId?: number) {
  return db.transaction(async tx => {
    const rows = await pendingOperationalActivities(tx, now.toISOString(), organizationId);
    if (!rows.length) return 0;
    const groups = new Map<number, NoticeDraft[]>();
    for (const row of rows) {
      const draft = activityNotice(row);
      if (!draft) continue;
      const drafts = groups.get(row.organizationId) ?? [];
      drafts.push(draft);
      groups.set(row.organizationId, drafts);
    }
    let created = 0;
    for (const [org, drafts] of groups) created += await publish(tx, org, drafts, now, expires(now, dayMs));
    await tx.update(auditLogs).set({ notificationPending: false }).where(inArray(auditLogs.id, rows.map(row => row.id)));
    return created;
  });
}

async function enqueuePayments(db: Database, now: Date, organizationId?: number) {
  const iso = now.toISOString();
  return db.transaction(async tx => {
    const rows = await tx.select({
      transactionId: payments.transactionId, organizationId: payments.organizationId, queuedAt: payments.queuedAt,
      entry: ledger, client: clients.name, details: financeEntryDetails, supplier: financeClassifications.name,
    }).from(payments)
      .innerJoin(organizations, and(eq(organizations.id, payments.organizationId), eq(organizations.status, 'active')))
      .leftJoin(ledger, and(eq(ledger.id, payments.transactionId), eq(ledger.organizationId, payments.organizationId)))
      .leftJoin(clients, and(eq(clients.id, ledger.clientId), eq(clients.organizationId, payments.organizationId)))
      .leftJoin(financeEntryDetails, and(eq(financeEntryDetails.transactionId, ledger.id), eq(financeEntryDetails.organizationId, payments.organizationId)))
      .leftJoin(financeClassifications, and(eq(financeClassifications.id, financeEntryDetails.supplierId), eq(financeClassifications.organizationId, payments.organizationId)))
      .where(and(lte(payments.queuedAt, iso), organizationId ? eq(payments.organizationId, organizationId) : undefined))
      .orderBy(asc(payments.queuedAt), asc(payments.transactionId)).limit(150);
    const titles = [...new Set(rows.flatMap(row => row.details?.obligationId ? [row.details.obligationId] : []))];
    const [obligations, allocations] = titles.length ? await Promise.all([
      tx.select({ id: ledger.id, cents: ledger.amount }).from(ledger).where(inArray(ledger.id, titles)),
      tx.select({
        title: financeEntryDetails.obligationId, principal: financeEntryDetails.principalCents, source: ledger.source,
      }).from(financeEntryDetails).innerJoin(ledger, and(eq(ledger.id, financeEntryDetails.transactionId),
        eq(ledger.organizationId, financeEntryDetails.organizationId), eq(ledger.status, 'realized')))
        .where(inArray(financeEntryDetails.obligationId, titles)),
    ]) : [[], []];
    const outstanding = new Map(obligations.map(row => [row.id, ledgerCents(row.cents)]));
    for (const row of allocations) {
      if (row.title) outstanding.set(row.title, (outstanding.get(row.title) ?? 0) - row.principal * allocationSign(row));
    }
    const groups = new Map<number, NoticeDraft[]>();
    for (const row of rows) {
      const entry = row.entry;
      if (!entry || !isOperationalPayment(entry)) continue;
      const income = entry.type === 'income';
      const license = entry.source === financeSources.appLicenseSettlement;
      const key = 'payment:' + entry.id;
      const scope = eq(financeEntryDetails.organizationId, row.organizationId);
      const [reversal] = await tx.select({ id: financeEntryDetails.transactionId }).from(financeEntryDetails).where(and(
        scope, eq(financeEntryDetails.reversesId, entry.id),
      )).limit(1);
      if (reversal) continue;
      const subscription = income && entry.clientId && isSubscriptionCharge(entry);
      const date = cashDate(entry);
      const remaining = outstanding.get(row.details?.obligationId ?? 0) ?? 0;
      const description = [
        publicNotificationText(row.client ?? row.supplier ?? entry.description), publicNotificationText(entry.category),
        (income ? 'Recebido ' : 'Pago ') + noticeMoney(ledgerCents(entry.amount)), isDateKey(date) ? noticeDate(date) : '', 'Pagamento confirmado',
        remaining > 0 ? 'Saldo em aberto ' + noticeMoney(remaining) : '',
      ].filter(Boolean).join(' · ');
      const draft: NoticeDraft = {
        eventKey: key, kind: 'payment', license, tone: 'info',
        title: remaining > 0 ? (income ? 'Pagamento parcial recebido' : 'Baixa parcial registrada') : (income ? 'Pagamento recebido' : 'Conta paga'),
        description,
        destination: notificationPath(subscription
          ? { page: 'client', clientId: entry.clientId! }
          : { page: 'finance', section: 'movements', transactionId: entry.id }),
      };
      const current = groups.get(row.organizationId) ?? [];
      current.push(draft);
      groups.set(row.organizationId, current);
    }
    let created = 0;
    for (const [org, drafts] of groups) created += await publish(tx, org, drafts, now, expires(now, dayMs));
    if (rows.length) await tx.delete(payments).where(inArray(payments.transactionId, rows.map(row => row.transactionId)));
    return created;
  });
}

export async function runOperationalPushJob({ now = new Date(), organizationId }: { now?: Date; organizationId?: number } = {}) {
  const readiness = await Promise.all([
    ensureOperationalNotificationSchema(), ensureFinancialPlanningSchema(), ensureSubscriptionBillingSchema(), ensureEnterpriseFinanceSchema(),
    ensureAppLicenseSchema(), ensureClientDevicesSchema(), ensureFinanceDocumentSchema(),
  ]);
  if (!readiness.every(Boolean)) throw new BillingPushError('As fontes de notificações ainda não estão disponíveis.', 503);
  const day = saoPauloDateKey(now);
  const iso = now.toISOString();
  const result = await withBillingPushJobLock(async db => {
    const totals = { created: await enqueuePayments(db, now, organizationId), accepted: 0, retrying: 0, failed: 0, expired: 0, skipped: 0 };
    totals.created += await enqueueActivities(db, now, organizationId);
    const dueByOrg = new Map<number, Promise<OutstandingNotice[]>>();
    function outstanding(org: number) {
      if (!dueByOrg.has(org)) dueByOrg.set(org, outstandingNotices(db, org, day));
      return dueByOrg.get(org)!;
    }
    if (!organizationId) {
      // Daily event keys remain unchanged, including those already emitted by
      // previous versions. The global job lock and unique key prevent duplicates.
      const active = await db.select({ id: organizations.id }).from(organizations)
        .where(eq(organizations.status, 'active')).orderBy(asc(organizations.id));
      for (const org of active) {
        try {
          const published = await db.select({ key: notifications.eventKey }).from(notifications).where(and(
            eq(notifications.organizationId, org.id),
            sql`(${notifications.eventKey} = ${'summary:' + day} OR (${notifications.kind} IN ('receivable','payable') AND ${notifications.eventKey} LIKE ${'%:' + day}))`,
          ));
          const sent = new Set(published.map(row => row.key));
          const current = await outstanding(org.id);
          const drafts = current.flatMap(item => scheduledReminder(reminderNotice(item, day), item.registeredAt, item.key, now, sent) ?? []);
          if (billingLocalTime(now) >= '08:00' && !sent.has('summary:' + day)) drafts.unshift(operationalSummary(current, day));
          if (drafts.length) totals.created += await db.transaction(tx => publish(tx, org.id, drafts, now, expires(now, dayMs)));
          dueByOrg.delete(org.id);
        } catch (error) {
          totals.failed += 1;
          const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : error;
          const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
          console.warn('[operational-push] Falha ao preparar lembretes.', {
            organizationId: org.id, code, error: error instanceof Error ? error.name : 'unknown',
          });
        }
      }
    }
    if (!billingVapidDetails()) return { ...totals, pushAvailable: false };
    if (!organizationId) {
      await db.execute(sql`
        UPDATE billing_push_subscriptions s
        LEFT JOIN users u ON u.id = s.user_id AND u.organization_id = s.organization_id
        LEFT JOIN organizations o ON o.id = s.organization_id
        SET s.revoked_at = ${iso}
        WHERE s.revoked_at IS NULL AND (u.id IS NULL OR o.id IS NULL OR u.status <> 'active' OR o.status <> 'active')
      `);
      await db.execute(sql`
        UPDATE operational_push_deliveries d
        JOIN operational_notifications n ON n.id = d.notification_id
        JOIN billing_push_subscriptions s ON s.id = d.subscription_id
        LEFT JOIN users u ON u.id = s.user_id AND u.organization_id = n.organization_id
        JOIN organizations o ON o.id = n.organization_id
        SET d.state = 'expired'
        WHERE d.state = 'pending' AND (n.expires_at <= ${iso} OR s.revoked_at IS NOT NULL OR u.id IS NULL
          OR u.status <> 'active' OR o.status <> 'active' OR s.organization_id <> n.organization_id)
      `);
    }
    const queue = await db.select({
      id: deliveries.id, attempts: deliveries.attempts, device: subscriptions, event: notifications,
    }).from(deliveries).innerJoin(notifications, eq(notifications.id, deliveries.notificationId))
      .innerJoin(subscriptions, and(eq(subscriptions.id, deliveries.subscriptionId), eq(subscriptions.organizationId, notifications.organizationId)))
      .innerJoin(users, and(eq(users.id, subscriptions.userId), eq(users.organizationId, notifications.organizationId), eq(users.status, 'active')))
      .innerJoin(organizations, and(eq(organizations.id, notifications.organizationId), eq(organizations.status, 'active')))
      .where(and(eq(deliveries.state, 'pending'), lte(deliveries.nextAttemptAt, iso), gt(notifications.expiresAt, iso), isNull(subscriptions.revokedAt),
        organizationId ? and(eq(notifications.organizationId, organizationId), inArray(notifications.kind, ['payment', 'activity'])) : undefined))
      .orderBy(asc(deliveries.nextAttemptAt), asc(deliveries.id)).limit(48);
    const dueEvents = new Map<number, Promise<Map<string, NoticeDraft>>>();
    function validReminders(org: number) {
      if (!dueEvents.has(org)) dueEvents.set(org, outstanding(org).then(rows => new Map(rows.flatMap(row => {
        const event = reminderNotice(row, day);
        return event ? [[event.eventKey, event]] : [];
      }))));
      return dueEvents.get(org)!;
    }
    for (let index = 0; index < queue.length; index += 8) {
      // The advisory lock owns a single connection; resolve ledger reads before fan-out.
      const batch = queue.slice(index, index + 8);
      for (const org of new Set(batch.filter(task => isDueReminder(task.event.kind)).map(task => task.event.organizationId))) {
        await validReminders(org).catch(() => undefined);
      }
      await Promise.all(batch.map(async task => {
        const filter = eq(deliveries.id, task.id);
        let message: Pick<NoticeDraft, 'title' | 'description' | 'destination'> | undefined = task.event;
        if (isDueReminder(task.event.kind)) {
          try { message = (await validReminders(task.event.organizationId)).get(task.event.eventKey); }
          catch { totals.failed += 1; return; }
          if (!message) {
            await db.update(deliveries).set({ state: 'skipped' }).where(filter);
            totals.skipped += 1;
            return;
          }
        }
        const attempt = task.attempts + 1;
        const nextAttemptAt = expires(now, [2, 5, 15][Math.min(attempt - 1, 2)] * 60_000);
        await db.update(deliveries).set({ attempts: attempt, nextAttemptAt, state: attempt >= 4 ? 'failed' : 'pending' }).where(filter);
        const scope = and(eq(subscriptions.id, task.device.id), eq(subscriptions.endpointHash, task.device.endpointHash), isNull(subscriptions.revokedAt));
        const [valid] = await db.select({ owner: deviceOwner }).from(subscriptions)
          .innerJoin(users, and(eq(users.id, subscriptions.userId), eq(users.organizationId, subscriptions.organizationId), eq(users.status, 'active')))
          .innerJoin(notifications, and(eq(notifications.id, task.event.id), gt(notifications.expiresAt, new Date().toISOString())))
          .where(scope).limit(1);
        if (!valid || !mayReceiveNotification(task.event.audience, task.event.recipientUserId, valid.owner)) {
          await db.update(deliveries).set({ state: 'skipped' }).where(filter);
          totals.skipped += 1;
          return;
        }
        let status: number;
        try {
          const response = await sendBillingPush({
            endpoint: task.device.endpoint, keys: { p256dh: task.device.p256dh, auth: task.device.authSecret },
          }, {
            // The previous installed worker already accepts numeric billing tags.
            title: message.title, body: compact(message.description, 900), tag: 'billing-6' + String(task.event.id).padStart(12, '0'),
            href: message.destination, timestamp: Date.parse(task.event.createdAt),
          }, isDueReminder(task.event.kind) ? 600 : 3600);
          status = response.statusCode;
        } catch (error) {
          const status = pushErrorStatus(error);
          const reason = pushErrorReason(error, task.device.endpoint);
          const expired = status === 404 || status === 410;
          const at = new Date().toISOString();
          await db.update(subscriptions).set({
            lastPushAt: at, lastPushStatus: status, lastPushReason: reason,
            ...(expired ? { revokedAt: at } : {}),
          }).where(scope);
          if (expired) {
            await db.update(deliveries).set({ state: 'expired' }).where(filter);
            totals.expired += 1;
          } else if (attempt < 4 && (!status || status === 429 || status >= 500)) {
            totals.retrying += 1;
          } else {
            await db.update(deliveries).set({ state: 'failed' }).where(filter);
            console.warn('[operational-push] Serviço rejeitou a notificação.', { deliveryId: task.id, status, reason, attempt });
            totals.failed += 1;
          }
          return;
        }
        await db.update(deliveries).set({ state: 'accepted' }).where(filter);
        const at = new Date().toISOString();
        await db.update(subscriptions).set({ lastContactAt: at, lastPushAt: at, lastPushStatus: status, lastPushReason: null }).where(scope);
        totals.accepted += 1;
      }));
    }
    return { ...totals, pushAvailable: true };
  });
  return result ?? { skipped: 'running' };
}
