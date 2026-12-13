import {
  bigint,
  boolean,
  char,
  customType,
  double,
  index,
  int,
  mysqlTable,
  primaryKey,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

export const organizations = mysqlTable('organizations', {
  id: int('id').autoincrement().primaryKey(),
  name: varchar('name', { length: 191 }).notNull(),
  slug: varchar('slug', { length: 191 }).notNull(),
  status: varchar('status', { length: 32 }).notNull().default('active'),
  plan: varchar('plan', { length: 32 }).notNull().default('standard'),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [uniqueIndex('idx_organizations_slug').on(table.slug)]);

export const billingPushPreferences = mysqlTable('billing_push_preferences', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  userId: int('user_id').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  sendAt: varchar('send_at', { length: 5 }).notNull().default('08:00'),
  late: boolean('include_late').notNull().default(true),
  today: boolean('include_today').notNull().default(true),
  tomorrow: boolean('include_tomorrow').notNull().default(true),
  lastEvaluatedOn: varchar('last_evaluated_on', { length: 10 }),
}, (table) => [
  uniqueIndex('idx_billing_push_pref_owner').on(table.organizationId, table.userId),
  index('idx_billing_push_pref_schedule').on(table.enabled, table.lastEvaluatedOn, table.sendAt),
]);

export const billingPushSubscriptions = mysqlTable('billing_push_subscriptions', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  userId: int('user_id').notNull(),
  endpointHash: varchar('endpoint_hash', { length: 64 }).notNull(),
  endpoint: text('endpoint').notNull(),
  p256dh: varchar('p256dh', { length: 100 }).notNull(),
  authSecret: varchar('auth_secret', { length: 32 }).notNull(),
  revokedAt: varchar('revoked_at', { length: 35 }),
  lastTestAt: varchar('last_test_at', { length: 35 }),
  registeredAt: varchar('registered_at', { length: 35 }),
  lastSyncedAt: varchar('last_synced_at', { length: 35 }),
  lastContactAt: varchar('last_contact_at', { length: 35 }),
  deviceLabel: varchar('device_label', { length: 80 }).notNull().default(''),
  lastPushAt: varchar('last_push_at', { length: 35 }),
  lastPushStatus: int('last_push_status'),
  lastPushReason: varchar('last_push_reason', { length: 40 }),
}, (table) => [
  uniqueIndex('idx_billing_push_endpoint').on(table.endpointHash),
  index('idx_billing_push_sub_owner').on(table.organizationId, table.userId, table.revokedAt),
]);

export const billingPushNotifications = mysqlTable('billing_push_notifications', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  userId: int('user_id').notNull(),
  billingDay: varchar('billing_day', { length: 10 }).notNull(),
  late: int('late').notNull(),
  today: int('due_today').notNull(),
  tomorrow: int('due_tomorrow').notNull(),
  overdueCents: double('overdue_cents').notNull(),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
  readAt: varchar('read_at', { length: 35 }),
}, (table) => [
  uniqueIndex('idx_billing_push_daily').on(table.organizationId, table.userId, table.billingDay),
  index('idx_billing_push_unread').on(table.organizationId, table.userId, table.readAt),
]);

export const billingPushDeliveries = mysqlTable('billing_push_deliveries', {
  id: int('id').autoincrement().primaryKey(),
  notificationId: int('notification_id').notNull(),
  subscriptionId: int('subscription_id').notNull(),
  billingDay: varchar('billing_day', { length: 10 }).notNull(),
  state: varchar('state', { length: 16 }).notNull().default('pending'),
  attempts: int('attempts').notNull().default(0),
  nextAttemptAt: varchar('next_attempt_at', { length: 35 }).notNull(),
}, (table) => [
  uniqueIndex('idx_billing_push_delivery').on(table.notificationId, table.subscriptionId),
  index('idx_billing_push_queue').on(table.state, table.billingDay, table.nextAttemptAt),
]);

export const notificationReads = mysqlTable('notification_reads', {
  organizationId: int('organization_id').notNull(),
  userId: int('user_id').notNull(),
  notificationKey: varchar('notification_key', { length: 100 }).notNull(),
  readAt: varchar('read_at', { length: 35 }).notNull(),
}, (table) => [primaryKey({ columns: [table.organizationId, table.userId, table.notificationKey] })]);

export const operationalNotifications = mysqlTable('operational_notifications', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  eventKey: varchar('event_key', { length: 100 }).notNull(),
  kind: varchar('kind', { length: 16 }).notNull(),
  tone: varchar('tone', { length: 16 }).notNull(),
  license: boolean('is_license').notNull().default(false),
  title: varchar('title', { length: 191 }).notNull(),
  description: text('description').notNull(),
  destination: varchar('destination', { length: 191 }).notNull(),
  audience: varchar('audience', { length: 16 }).notNull().default('organization'),
  recipientUserId: int('recipient_user_id'),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
  expiresAt: varchar('expires_at', { length: 35 }),
}, (table) => [
  uniqueIndex('idx_operational_event').on(table.organizationId, table.eventKey),
  index('idx_operational_feed').on(table.organizationId, table.createdAt, table.id),
  index('idx_operational_expiry').on(table.expiresAt),
]);

export const operationalPushDeliveries = mysqlTable('operational_push_deliveries', {
  id: int('id').autoincrement().primaryKey(),
  notificationId: int('notification_id').notNull(),
  subscriptionId: int('subscription_id').notNull(),
  state: varchar('state', { length: 16 }).notNull().default('pending'),
  attempts: int('attempts').notNull().default(0),
  nextAttemptAt: varchar('next_attempt_at', { length: 35 }).notNull(),
}, (table) => [
  uniqueIndex('idx_operational_delivery').on(table.notificationId, table.subscriptionId),
  index('idx_operational_push_queue').on(table.state, table.nextAttemptAt, table.id),
]);

export const operationalPaymentOutbox = mysqlTable('operational_payment_outbox', {
  transactionId: int('transaction_id').primaryKey(),
  organizationId: int('organization_id').notNull(),
  queuedAt: varchar('queued_at', { length: 35 }).notNull(),
}, (table) => [index('idx_operational_payment_org').on(table.organizationId, table.queuedAt)]);

export const categories = mysqlTable('categories', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  name: varchar('name', { length: 191 }).notNull(),
}, (table) => [uniqueIndex('idx_categories_org_name').on(table.organizationId, table.name)]);

export const clients = mysqlTable('clients', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  name: varchar('name', { length: 191 }).notNull(),
  phone: varchar('phone', { length: 40 }).notNull(),
  whatsapp: varchar('whatsapp', { length: 40 }).notNull().default(''),
  telegramChatId: varchar('telegram_chat_id', { length: 100 }),
  categoryId: int('category_id').references(() => categories.id, { onDelete: 'set null' }),
  observation: text('observation').notNull(),
  dueDate: varchar('due_date', { length: 10 }).notNull(),
  amount: double('amount').notNull().default(0),
  blockStatus: varchar('block_status', { length: 32 }).notNull().default('active'),
  blockedAt: varchar('blocked_at', { length: 35 }),
  lastPaidAt: varchar('last_paid_at', { length: 35 }),
  billingStatus: varchar('billing_status', { length: 32 }).notNull().default('normal'),
  billingReason: varchar('billing_reason', { length: 500 }).notNull().default(''),
  billingStartedAt: varchar('billing_started_at', { length: 35 }),
  billingEndsAt: varchar('billing_ends_at', { length: 10 }),
  createdAt: varchar('created_at', { length: 35 }).notNull().default(''),
}, (table) => [
  index('idx_clients_due_date').on(table.dueDate),
  index('idx_clients_name').on(table.name),
  index('idx_clients_category_id').on(table.categoryId),
  index('idx_clients_organization_id').on(table.organizationId),
]);

export const clientPhones = mysqlTable('client_phones', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
  label: varchar('label', { length: 50 }).notNull().default(''),
  phone: varchar('phone', { length: 40 }).notNull(),
  sortOrder: int('sort_order').notNull().default(0),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  index('idx_client_phones_client').on(table.clientId),
  index('idx_client_phones_organization').on(table.organizationId),
  uniqueIndex('idx_client_phones_client_phone').on(table.clientId, table.phone),
]);

export const clientDevices = mysqlTable('client_devices', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
  tv: varchar('tv', { length: 191 }).notNull().default(''),
  app: varchar('app', { length: 191 }).notNull().default(''),
  macAddress: varchar('mac_address', { length: 17 }),
  device: varchar('device', { length: 191 }).notNull().default(''),
  location: varchar('location', { length: 191 }).notNull().default(''),
  sortOrder: int('sort_order').notNull().default(0),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  index('idx_client_devices_client').on(table.clientId),
  index('idx_client_devices_organization').on(table.organizationId),
  uniqueIndex('idx_client_devices_org_mac').on(table.organizationId, table.macAddress),
]);

export const notes = mysqlTable('notes', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  title: varchar('title', { length: 191 }).notNull(),
  content: text('content').notNull(),
  createdAt: varchar('created_at', { length: 35 }).notNull().default(''),
});

export const settings = mysqlTable('settings', {
  key: varchar('key', { length: 191 }).primaryKey(),
  value: text('value').notNull(),
});

export const users = mysqlTable('users', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
  financeAccess: boolean('finance_access').notNull().default(false),
  name: varchar('name', { length: 191 }).notNull(),
  email: varchar('email', { length: 254 }).notNull(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  role: varchar('role', { length: 32 }).notNull().default('member'),
  status: varchar('status', { length: 32 }).notNull().default('active'),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
  lastLoginAt: varchar('last_login_at', { length: 35 }),
  createdBy: int('created_by'),
}, (table) => [
  uniqueIndex('idx_users_email').on(table.email),
  index('idx_users_organization_id').on(table.organizationId),
]);

export const sessions = mysqlTable('sessions', {
  id: int('id').autoincrement().primaryKey(),
  userId: int('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  expiresAt: varchar('expires_at', { length: 35 }).notNull(),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  uniqueIndex('idx_sessions_token_hash').on(table.tokenHash),
  index('idx_sessions_user_id').on(table.userId),
  index('idx_sessions_expires_at').on(table.expiresAt),
]);

export const auditLogs = mysqlTable('audit_logs', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  userId: int('user_id').references(() => users.id, { onDelete: 'set null' }),
  action: varchar('action', { length: 100 }).notNull(),
  entityType: varchar('entity_type', { length: 100 }).notNull(),
  entityId: varchar('entity_id', { length: 100 }),
  details: varchar('details', { length: 500 }).notNull().default(''),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
  notificationPending: boolean('notification_pending').notNull().default(false),
  notificationTransactionId: int('notification_transaction_id'),
}, (table) => [
  index('idx_audit_logs_user_id').on(table.userId),
  index('idx_audit_logs_created_at').on(table.createdAt),
  index('idx_audit_logs_organization_id').on(table.organizationId),
  index('idx_audit_notification_pending').on(table.notificationPending, table.id),
]);

export const clientDuplicateDecisions = mysqlTable('client_duplicate_decisions', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  userId: int('user_id').references(() => users.id, { onDelete: 'set null' }),
  clientId: int('client_id').references(() => clients.id, { onDelete: 'set null' }),
  decision: varchar('decision', { length: 40 }).notNull(),
  risk: varchar('risk', { length: 16 }).notNull(),
  conflictClientIds: text('conflict_client_ids').notNull(),
  reasons: text('reasons').notNull(),
  justification: varchar('justification', { length: 500 }).notNull().default(''),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  index('idx_client_duplicate_decisions_org').on(table.organizationId),
  index('idx_client_duplicate_decisions_client').on(table.clientId),
  index('idx_client_duplicate_decisions_created').on(table.createdAt),
]);

export const whatsappConnections = mysqlTable('whatsapp_connections', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  provider: varchar('provider', { length: 32 }).notNull(),
  displayPhone: varchar('display_phone', { length: 40 }).notNull().default(''),
  secretData: text('secret_data').notNull(),
  status: varchar('status', { length: 32 }).notNull().default('configured'),
  verifiedName: varchar('verified_name', { length: 191 }).notNull().default(''),
  lastCheckedAt: varchar('last_checked_at', { length: 35 }),
  updatedAt: varchar('updated_at', { length: 35 }).notNull(),
}, (table) => [uniqueIndex('idx_whatsapp_connections_org').on(table.organizationId)]);

export const messageLogs = mysqlTable('message_logs', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id'),
  kind: varchar('kind', { length: 32 }).notNull(),
  status: varchar('status', { length: 32 }).notNull(),
  recipient: varchar('recipient', { length: 40 }).notNull(),
  messagePreview: varchar('message_preview', { length: 500 }).notNull().default(''),
  providerMessageId: varchar('provider_message_id', { length: 191 }),
  error: varchar('error', { length: 500 }).notNull().default(''),
  scheduledFor: varchar('scheduled_for', { length: 35 }),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  index('idx_message_logs_organization_id').on(table.organizationId),
  index('idx_message_logs_created_at').on(table.createdAt),
  index('idx_message_logs_schedule').on(table.organizationId, table.clientId, table.kind, table.scheduledFor),
]);

export const whatsappCollectionSettings = mysqlTable('whatsapp_collection_settings', {
  organizationId: int('organization_id').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  enabledAt: varchar('enabled_at', { length: 35 }),
  rules: text('rules').notNull(),
  approvedTemplates: text('approved_templates').notNull(),
  phoneNumberId: varchar('phone_number_id', { length: 32 }),
  businessAccountId: varchar('business_account_id', { length: 32 }),
  verifiedAt: varchar('verified_at', { length: 35 }),
  displayPhone: varchar('display_phone', { length: 40 }),
  connectionDigest: varchar('connection_digest', { length: 64 }),
  lastJobAt: varchar('last_job_at', { length: 35 }),
  retryAfterAt: varchar('retry_after_at', { length: 35 }),
}, table => [uniqueIndex('idx_wa_collection_sender').on(table.phoneNumberId)]);

export const whatsappCollectionContacts = mysqlTable('whatsapp_collection_contacts', {
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull(),
  phone: varchar('phone', { length: 15 }).notNull(),
  automatic: boolean('automatic').notNull().default(false),
  automaticSince: varchar('automatic_since', { length: 35 }),
  consentAt: varchar('consent_at', { length: 35 }).notNull(),
  revokedAt: varchar('revoked_at', { length: 35 }),
}, table => [
  primaryKey({ columns: [table.organizationId, table.clientId] }),
  index('idx_wa_collection_contact_phone').on(table.organizationId, table.phone),
]);

export const whatsappCollectionConsents = mysqlTable('whatsapp_collection_consents', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull(),
  phone: varchar('phone', { length: 15 }).notNull(),
  action: varchar('action', { length: 16 }).notNull(),
  evidence: varchar('evidence', { length: 300 }).notNull(),
  actorId: int('actor_id'),
  recordedAt: varchar('recorded_at', { length: 35 }).notNull(),
}, table => [index('idx_wa_collection_consent_history').on(table.organizationId, table.clientId, table.id)]);

export const whatsappCollectionMessages = mysqlTable('whatsapp_collection_messages', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull(),
  eventKey: varchar('event_key', { length: 96 }).notNull(),
  kind: varchar('kind', { length: 16 }).notNull(),
  dueDate: varchar('due_date', { length: 10 }),
  paymentId: int('payment_id'),
  scheduledFor: varchar('scheduled_for', { length: 16 }).notNull(),
  nextAttemptAt: varchar('next_attempt_at', { length: 35 }).notNull().default(''),
  state: varchar('state', { length: 16 }).notNull().default('scheduled'),
  attempts: int('attempts').notNull().default(0),
  correlationId: varchar('correlation_id', { length: 36 }),
  providerMessageId: varchar('provider_message_id', { length: 191 }),
  phoneNumberId: varchar('phone_number_id', { length: 32 }),
  businessAccountId: varchar('business_account_id', { length: 32 }),
  recipient: varchar('recipient', { length: 15 }),
  templateName: varchar('template_name', { length: 120 }),
  amountCents: bigint('amount_cents', { mode: 'number' }),
  requestedBy: int('requested_by'),
  reason: varchar('reason', { length: 240 }).notNull().default(''),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
  updatedAt: varchar('updated_at', { length: 35 }).notNull(),
  providerStatusAt: varchar('provider_status_at', { length: 35 }),
}, table => [
  uniqueIndex('idx_wa_collection_event').on(table.organizationId, table.eventKey),
  uniqueIndex('idx_wa_collection_callback').on(table.correlationId),
  uniqueIndex('idx_wa_collection_provider').on(table.providerMessageId),
  index('idx_wa_collection_queue').on(table.organizationId, table.state, table.scheduledFor, table.nextAttemptAt, table.id),
  index('idx_wa_collection_history').on(table.organizationId, table.clientId, table.id),
]);

export const loginAttempts = mysqlTable('login_attempts', {
  key: varchar('key', { length: 64 }).primaryKey(),
  failures: int('failures').notNull().default(0),
  blockedUntil: varchar('blocked_until', { length: 35 }),
  updatedAt: varchar('updated_at', { length: 35 }).notNull(),
});

export const efiPixCharges = mysqlTable('efi_pix_charges', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  environment: varchar('environment', { length: 12 }).notNull(),
  clientId: int('client_id').notNull(),
  clientName: varchar('client_name', { length: 191 }).notNull(),
  accountId: int('account_id').notNull(),
  dueDate: varchar('due_date', { length: 10 }).notNull(),
  billingRevision: int('billing_revision').notNull(),
  expectedCents: bigint('expected_cents', { mode: 'number' }).notNull(),
  openDueDate: varchar('open_due_date', { length: 10 }),
  txid: char('txid', { length: 32 }).notNull(),
  keyDigest: char('key_digest', { length: 64 }).notNull(),
  locationId: int('location_id'),
  state: varchar('state', { length: 16 }).notNull(),
  pixCode: varchar('pix_code', { length: 1024 }),
  qrImage: text('qr_image'),
  expiresAt: varchar('expires_at', { length: 35 }).notNull(),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
  updatedAt: varchar('updated_at', { length: 35 }).notNull(),
  nextCheckAt: varchar('next_check_at', { length: 35 }).notNull(),
  lastCheckedAt: varchar('last_checked_at', { length: 35 }),
  result: varchar('result', { length: 240 }).notNull().default(''),
}, (table) => [
  uniqueIndex('idx_efi_charge_txid').on(table.txid),
  uniqueIndex('idx_efi_charge_open').on(table.organizationId, table.environment, table.clientId, table.openDueDate),
  index('idx_efi_charge_list').on(table.organizationId, table.environment, table.id),
  index('idx_efi_charge_poll').on(table.organizationId, table.environment, table.nextCheckAt, table.id),
]);

export const efiPixPayments = mysqlTable('efi_pix_payments', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  environment: varchar('environment', { length: 12 }).notNull(),
  chargeId: int('charge_id').notNull(),
  e2eId: char('e2e_id', { length: 32 }).notNull(),
  grossCents: bigint('gross_cents', { mode: 'number' }).notNull(),
  feeCents: bigint('fee_cents', { mode: 'number' }),
  feeSource: varchar('fee_source', { length: 16 }),
  paidAt: varchar('paid_at', { length: 35 }).notNull(),
  state: varchar('state', { length: 16 }).notNull(),
  receiptId: int('receipt_id'),
  feeId: int('fee_id'),
  recordedAt: varchar('recorded_at', { length: 35 }).notNull(),
  updatedAt: varchar('updated_at', { length: 35 }).notNull(),
  reason: varchar('reason', { length: 240 }).notNull().default(''),
}, (table) => [
  uniqueIndex('idx_efi_payment_bank').on(table.environment, table.e2eId),
  uniqueIndex('idx_efi_payment_receipt').on(table.receiptId),
  index('idx_efi_payment_charge').on(table.organizationId, table.chargeId, table.id),
  index('idx_efi_payment_list').on(table.organizationId, table.environment, table.id),
]);

export const efiPixWebhookEvents = mysqlTable('efi_pix_webhook_events', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  environment: varchar('environment', { length: 12 }).notNull(),
  txid: char('txid', { length: 32 }).notNull(),
  e2eId: char('e2e_id', { length: 32 }).notNull(),
  feeCents: bigint('fee_cents', { mode: 'number' }),
  attempts: int('attempts').notNull().default(0),
  done: boolean('done').notNull().default(false),
  receivedAt: varchar('received_at', { length: 35 }).notNull(),
  nextAttemptAt: varchar('next_attempt_at', { length: 35 }).notNull(),
}, (table) => [
  uniqueIndex('idx_efi_webhook_payment').on(table.environment, table.e2eId),
  index('idx_efi_webhook_pending').on(table.organizationId, table.environment, table.done, table.nextAttemptAt, table.id),
]);

export const financialTransactions = mysqlTable('financial_transactions', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').references(() => clients.id, { onDelete: 'set null' }),
  createdBy: int('created_by').references(() => users.id, { onDelete: 'set null' }),
  type: varchar('type', { length: 24 }).notNull(),
  category: varchar('category', { length: 100 }).notNull(),
  description: varchar('description', { length: 300 }).notNull(),
  amount: double('amount').notNull(),
  transactionDate: varchar('transaction_date', { length: 10 }).notNull(),
  status: varchar('status', { length: 24 }).notNull().default('realized'),
  settledDate: varchar('settled_date', { length: 10 }),
  source: varchar('source', { length: 32 }).notNull().default('manual'),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  index('idx_financial_transactions_org_date').on(table.organizationId, table.transactionDate),
  index('idx_financial_transactions_org_status').on(table.organizationId, table.status),
  index('idx_financial_transactions_client').on(table.clientId),
  index('idx_financial_transactions_created_by').on(table.createdBy),
]);

export const financeAccounts = mysqlTable('finance_accounts', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  kind: varchar('kind', { length: 12 }).notNull(),
}, (table) => [uniqueIndex('idx_finance_account_name').on(table.organizationId, table.name)]);

// Device and customer IDs are historical references even when the operational record is removed.
export const deviceAppLicenses = mysqlTable('device_app_licenses', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull(),
  deviceId: int('device_id').notNull(),
  app: varchar('app', { length: 191 }).notNull(),
  activatedOn: varchar('activated_on', { length: 10 }).notNull(),
  expiresOn: varchar('expires_on', { length: 10 }).notNull(),
  titleId: int('title_id').references(() => financialTransactions.id),
  paymentMethod: varchar('payment_method', { length: 16 }).notNull().default(''),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  index('idx_app_license_device').on(table.organizationId, table.deviceId, table.activatedOn),
  uniqueIndex('idx_app_license_title').on(table.titleId),
]);

export const financeClassifications = mysqlTable('finance_classifications', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  kind: varchar('kind', { length: 16 }).notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  financialType: varchar('financial_type', { length: 24 }).notNull().default(''),
  parentId: int('parent_id').notNull().default(0),
  reference: varchar('reference', { length: 191 }).notNull().default(''),
}, (table) => [uniqueIndex('idx_finance_classification_name').on(
  table.organizationId, table.kind, table.financialType, table.parentId, table.name,
)]);

export const financeOperations = mysqlTable('finance_operations', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  requestId: varchar('request_id', { length: 36 }).notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  action: varchar('action', { length: 24 }).notNull(),
  targetTransactionId: int('target_transaction_id').references(() => financialTransactions.id),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [uniqueIndex('idx_finance_operation_request').on(table.organizationId, table.requestId)]);

// New metadata is optional so the subscription service and historical entries keep their original ledger.
export const financeEntryDetails = mysqlTable('finance_entry_details', {
  transactionId: int('transaction_id').primaryKey().references(() => financialTransactions.id),
  organizationId: int('organization_id').notNull(),
  operationId: int('operation_id').references(() => financeOperations.id),
  accountId: int('account_id').references(() => financeAccounts.id),
  categoryId: int('category_id').references(() => financeClassifications.id),
  costCenterId: int('cost_center_id').references(() => financeClassifications.id),
  supplierId: int('supplier_id').references(() => financeClassifications.id),
  issueDate: varchar('issue_date', { length: 10 }),
  competenceDate: varchar('competence_date', { length: 10 }),
  obligationId: int('obligation_id').references(() => financialTransactions.id),
  reversesId: int('reverses_id').references(() => financialTransactions.id),
  principalCents: bigint('principal_cents', { mode: 'number' }).notNull().default(0),
  interestCents: bigint('interest_cents', { mode: 'number' }).notNull().default(0),
  penaltyCents: bigint('penalty_cents', { mode: 'number' }).notNull().default(0),
  discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
  cancelledOn: varchar('cancelled_on', { length: 10 }),
  reconciledOn: varchar('reconciled_on', { length: 10 }),
  reconciliationReference: varchar('reconciliation_reference', { length: 191 }),
}, (table) => [
  index('idx_finance_details_obligation').on(table.organizationId, table.obligationId),
  uniqueIndex('idx_finance_reversal_target').on(table.reversesId),
]);

const receiptBytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'mediumblob' });

export const financeReceipts = mysqlTable('finance_receipts', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  transactionId: int('transaction_id').notNull().references(() => financialTransactions.id),
  name: varchar('name', { length: 191 }).notNull(),
  mime: varchar('mime', { length: 64 }).notNull(),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  bytes: receiptBytes('bytes').notNull(),
}, (table) => [
  uniqueIndex('idx_finance_receipt_hash').on(table.organizationId, table.transactionId, table.sha256),
  index('idx_finance_receipt_org_sha').on(table.organizationId, table.sha256),
]);

export const financeDocumentDetails = mysqlTable('finance_document_details', {
  receiptId: int('receipt_id').primaryKey().references(() => financeReceipts.id, { onDelete: 'cascade' }),
  organizationId: int('organization_id').notNull(),
  taxId: varchar('tax_id', { length: 14 }).notNull(),
  documentNumber: varchar('document_number', { length: 40 }).notNull(),
  accessKey: varchar('access_key', { length: 44 }).notNull(),
  pixId: varchar('pix_id', { length: 64 }).notNull(),
  reviewedFields: text('reviewed_fields').notNull(),
  addedBy: int('added_by').references(() => users.id, { onDelete: 'set null' }),
  addedAt: varchar('added_at', { length: 35 }).notNull(),
  updatedBy: int('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: varchar('updated_at', { length: 35 }).notNull(),
}, (table) => [
  index('idx_finance_document_access').on(table.organizationId, table.accessKey),
  index('idx_finance_document_pix').on(table.organizationId, table.pixId),
  index('idx_finance_document_number').on(table.organizationId, table.documentNumber),
]);

export const clientSubscriptions = mysqlTable('client_subscriptions', {
  clientId: int('client_id').primaryKey().references(() => clients.id, { onDelete: 'cascade' }),
  organizationId: int('organization_id').notNull(),
  planName: varchar('plan_name', { length: 191 }).notNull().default(''),
  cycle: varchar('cycle', { length: 20 }).notNull().default('monthly'),
  nextRegularCycle: varchar('next_regular_cycle', { length: 20 }).notNull().default('monthly'),
  anchorDay: int('anchor_day').notNull(),
  revision: int('revision').notNull().default(0),
}, (table) => [index('idx_client_subscriptions_org').on(table.organizationId)]);

export const subscriptionEvents = mysqlTable('subscription_events', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull(),
  actorId: int('actor_id').references(() => users.id, { onDelete: 'set null' }),
  action: varchar('action', { length: 32 }).notNull(),
  reason: text('reason').notNull(),
  startsOn: varchar('starts_on', { length: 10 }),
  endsBefore: varchar('ends_before', { length: 10 }),
  coverageKind: varchar('coverage_kind', { length: 24 }),
  financialTransactionId: int('financial_transaction_id').references(() => financialTransactions.id),
  chargeTransactionId: int('charge_transaction_id'),
  reversesEventId: int('reverses_event_id'),
  requestId: varchar('request_id', { length: 36 }).notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  beforeState: text('before_state').notNull(),
  afterState: text('after_state').notNull(),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  uniqueIndex('idx_subscription_event_request').on(table.organizationId, table.clientId, table.requestId),
  uniqueIndex('idx_subscription_event_receipt').on(table.financialTransactionId),
  uniqueIndex('idx_subscription_event_reversal').on(table.reversesEventId),
  index('idx_subscription_event_charge').on(table.chargeTransactionId),
  index('idx_subscription_events_period').on(table.organizationId, table.clientId, table.endsBefore),
]);

export const billingNotificationClaims = mysqlTable('billing_notification_claims', {
  id: int('id').autoincrement().primaryKey(),
  organizationId: int('organization_id').notNull(),
  clientId: int('client_id').notNull(),
  kind: varchar('kind', { length: 16 }).notNull(),
  dueDate: varchar('due_date', { length: 10 }).notNull(),
  sendDate: varchar('send_date', { length: 10 }).notNull(),
  createdAt: varchar('created_at', { length: 35 }).notNull(),
}, (table) => [
  uniqueIndex('idx_billing_notification_once').on(table.organizationId, table.clientId, table.kind, table.dueDate, table.sendDate),
]);
