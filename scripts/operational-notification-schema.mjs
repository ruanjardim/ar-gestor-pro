export const operationalNotificationMigrationName = '0015_operational_notifications';

const statements = [
  "CREATE TABLE IF NOT EXISTS operational_notifications (" +
    "id int AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL, event_key varchar(100) NOT NULL, " +
    "kind varchar(16) NOT NULL, tone varchar(16) NOT NULL, is_license boolean NOT NULL DEFAULT false, " +
    "title varchar(191) NOT NULL, description text NOT NULL, destination varchar(191) NOT NULL, " +
    "created_at varchar(35) NOT NULL, expires_at varchar(35), " +
    "UNIQUE INDEX idx_operational_event (organization_id, event_key), " +
    "INDEX idx_operational_feed (organization_id, created_at, id), INDEX idx_operational_expiry (expires_at))",
  "CREATE TABLE IF NOT EXISTS operational_push_deliveries (" +
    "id int AUTO_INCREMENT PRIMARY KEY, notification_id int NOT NULL, subscription_id int NOT NULL, " +
    "state varchar(16) NOT NULL DEFAULT 'pending', attempts int NOT NULL DEFAULT 0, next_attempt_at varchar(35) NOT NULL, " +
    "UNIQUE INDEX idx_operational_delivery (notification_id, subscription_id), " +
    "INDEX idx_operational_push_queue (state, next_attempt_at, id))",
  "CREATE TABLE IF NOT EXISTS operational_payment_outbox (" +
    "transaction_id int PRIMARY KEY, organization_id int NOT NULL, " +
    "queued_at varchar(35) NOT NULL, INDEX idx_operational_payment_org (organization_id, queued_at))",
];
const deviceColumns = {
  registered_at: 'varchar(35)',
  last_contact_at: 'varchar(35)',
  device_label: "varchar(80) NOT NULL DEFAULT ''",
  last_push_status: 'int',
  last_synced_at: 'varchar(35)',
  last_push_at: 'varchar(35)',
  last_push_reason: 'varchar(40)',
};

const auditColumns = { notification_pending: 'boolean NOT NULL DEFAULT false', notification_transaction_id: 'int' };
const audienceColumns = { audience: "varchar(16) NOT NULL DEFAULT 'organization'", recipient_user_id: 'int' };
const auditQueueIndex = 'idx_audit_notification_pending';

async function knownColumns(db, table) {
  const [columns] = await db.query(
    'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    [table],
  );
  return new Set(columns.map(column => column.COLUMN_NAME));
}

async function hasAuditQueueIndex(db) {
  const [indexes] = await db.query(
    "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs' AND INDEX_NAME = ? LIMIT 1",
    [auditQueueIndex],
  );
  return indexes.length > 0;
}

async function ensureColumns(db, table, definitions) {
  const known = await knownColumns(db, table);
  for (const [column, definition] of Object.entries(definitions)) {
    if (!known.has(column)) await db.query('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  }
}

export async function hasOperationalNotificationSchema(db) {
  const [[row]] = await db.query(
    "SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() " +
    "AND TABLE_NAME IN ('operational_notifications', 'operational_push_deliveries', 'operational_payment_outbox')",
  );
  if (Number(row?.total) !== statements.length) return false;
  const [devices, audit, audience, indexed] = await Promise.all([
    knownColumns(db, 'billing_push_subscriptions'), knownColumns(db, 'audit_logs'),
    knownColumns(db, 'operational_notifications'), hasAuditQueueIndex(db),
  ]);
  return indexed && Object.keys(deviceColumns).every(name => devices.has(name))
    && Object.keys(auditColumns).every(name => audit.has(name))
    && Object.keys(audienceColumns).every(name => audience.has(name));
}

export async function applyOperationalNotificationSchema(db) {
  await ensureColumns(db, 'billing_push_subscriptions', deviceColumns);
  for (const statement of statements) await db.query(statement + ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
  await ensureColumns(db, 'operational_notifications', audienceColumns);
  await ensureColumns(db, 'audit_logs', auditColumns);
  if (!await hasAuditQueueIndex(db)) {
    await db.query('ALTER TABLE audit_logs ADD INDEX ' + auditQueueIndex + ' (notification_pending, id)');
  }
}
