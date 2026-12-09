export const billingPushMigrationName = '0010_billing_push';

const statements = [
  `CREATE TABLE IF NOT EXISTS billing_push_preferences (
    id int AUTO_INCREMENT PRIMARY KEY,
    organization_id int NOT NULL,
    user_id int NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    send_at varchar(5) NOT NULL DEFAULT '08:00',
    include_late boolean NOT NULL DEFAULT true,
    include_today boolean NOT NULL DEFAULT true,
    include_tomorrow boolean NOT NULL DEFAULT true,
    last_evaluated_on varchar(10),
    UNIQUE INDEX idx_billing_push_pref_owner (organization_id, user_id),
    INDEX idx_billing_push_pref_schedule (enabled, last_evaluated_on, send_at)
  )`,
  `CREATE TABLE IF NOT EXISTS billing_push_subscriptions (
    id int AUTO_INCREMENT PRIMARY KEY,
    organization_id int NOT NULL,
    user_id int NOT NULL,
    endpoint_hash varchar(64) NOT NULL,
    endpoint text NOT NULL,
    p256dh varchar(100) NOT NULL,
    auth_secret varchar(32) NOT NULL,
    revoked_at varchar(35),
    last_test_at varchar(35),
    UNIQUE INDEX idx_billing_push_endpoint (endpoint_hash),
    INDEX idx_billing_push_sub_owner (organization_id, user_id, revoked_at)
  )`,
  `CREATE TABLE IF NOT EXISTS billing_push_notifications (
    id int AUTO_INCREMENT PRIMARY KEY,
    organization_id int NOT NULL,
    user_id int NOT NULL,
    billing_day varchar(10) NOT NULL,
    late int NOT NULL,
    due_today int NOT NULL,
    due_tomorrow int NOT NULL,
    overdue_cents double NOT NULL,
    created_at varchar(35) NOT NULL,
    read_at varchar(35),
    UNIQUE INDEX idx_billing_push_daily (organization_id, user_id, billing_day),
    INDEX idx_billing_push_unread (organization_id, user_id, read_at)
  )`,
  `CREATE TABLE IF NOT EXISTS billing_push_deliveries (
    id int AUTO_INCREMENT PRIMARY KEY,
    notification_id int NOT NULL,
    subscription_id int NOT NULL,
    billing_day varchar(10) NOT NULL,
    state varchar(16) NOT NULL DEFAULT 'pending',
    attempts int NOT NULL DEFAULT 0,
    next_attempt_at varchar(35) NOT NULL,
    UNIQUE INDEX idx_billing_push_delivery (notification_id, subscription_id),
    INDEX idx_billing_push_queue (state, billing_day, next_attempt_at)
  )`,
];

export async function hasBillingPushSchema(queryable) {
  const [rows] = await queryable.query(`
    SELECT COUNT(*) AS table_count FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (
      'billing_push_preferences', 'billing_push_subscriptions',
      'billing_push_notifications', 'billing_push_deliveries'
    )
  `);
  return Number(rows[0]?.table_count) === statements.length;
}

export async function applyBillingPushSchema(queryable) {
  for (const statement of statements) await queryable.query(statement);
}
