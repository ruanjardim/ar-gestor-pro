/** @typedef {Pick<import('mysql2/promise').Connection, 'query'>} Queryable */

export const subscriptionMigrationName = '0009_flexible_subscription_billing';
const correctionColumns = { charge_transaction_id: 'int', reverses_event_id: 'int' };
const correctionIndexes = {
  idx_subscription_event_charge: 'INDEX idx_subscription_event_charge (charge_transaction_id)',
  idx_subscription_event_reversal: 'UNIQUE INDEX idx_subscription_event_reversal (reverses_event_id)',
};

async function correctionSchema(executor) {
  const [columns] = await executor.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'subscription_events'",
  );
  const [indexes] = await executor.query("SHOW INDEX FROM subscription_events");
  return {
    columns: new Set(columns.map(row => row.COLUMN_NAME)),
    indexes: new Set(indexes.map(row => row.Key_name)),
  };
}

/** @param {Queryable} executor */
export async function hasSubscriptionBillingSchema(executor) {
  const [rows] = await executor.query(`
    SELECT TABLE_NAME FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME IN ('client_subscriptions', 'subscription_events', 'billing_notification_claims')
  `);
  if (!Array.isArray(rows) || rows.length !== 3) return false;
  const { columns, indexes } = await correctionSchema(executor);
  return Object.keys(correctionColumns).every(name => columns.has(name))
    && Object.keys(correctionIndexes).every(name => indexes.has(name));
}

/** @param {Queryable} executor */
export async function applySubscriptionBillingSchema(executor) {
  await executor.query(`
    CREATE TABLE IF NOT EXISTS client_subscriptions (
      client_id int NOT NULL PRIMARY KEY,
      organization_id int NOT NULL,
      plan_name varchar(191) NOT NULL DEFAULT '',
      cycle varchar(20) NOT NULL DEFAULT 'monthly',
      next_regular_cycle varchar(20) NOT NULL DEFAULT 'monthly',
      anchor_day int NOT NULL,
      revision int NOT NULL DEFAULT 0,
      INDEX idx_client_subscriptions_org (organization_id),
      CONSTRAINT client_subscription_client_fk FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
    )
  `);
  await executor.query(`
    CREATE TABLE IF NOT EXISTS subscription_events (
      id int NOT NULL AUTO_INCREMENT PRIMARY KEY,
      organization_id int NOT NULL,
      client_id int NOT NULL,
      actor_id int,
      action varchar(32) NOT NULL,
      reason text NOT NULL,
      starts_on varchar(10),
      ends_before varchar(10),
      coverage_kind varchar(24),
      financial_transaction_id int,
      charge_transaction_id int,
      reverses_event_id int,
      request_id varchar(36) NOT NULL,
      request_hash varchar(64) NOT NULL,
      before_state text NOT NULL,
      after_state text NOT NULL,
      created_at varchar(35) NOT NULL,
      UNIQUE INDEX idx_subscription_event_request (organization_id, client_id, request_id),
      UNIQUE INDEX idx_subscription_event_receipt (financial_transaction_id),
      UNIQUE INDEX idx_subscription_event_reversal (reverses_event_id),
      INDEX idx_subscription_event_charge (charge_transaction_id),
      INDEX idx_subscription_events_period (organization_id, client_id, ends_before),
      CONSTRAINT subscription_event_actor_fk FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT subscription_event_receipt_fk FOREIGN KEY (financial_transaction_id) REFERENCES financial_transactions(id)
    )
  `);
  await executor.query(`
    CREATE TABLE IF NOT EXISTS billing_notification_claims (
      id int NOT NULL AUTO_INCREMENT PRIMARY KEY,
      organization_id int NOT NULL,
      client_id int NOT NULL,
      kind varchar(16) NOT NULL,
      due_date varchar(10) NOT NULL,
      send_date varchar(10) NOT NULL,
      created_at varchar(35) NOT NULL,
      UNIQUE INDEX idx_billing_notification_once (organization_id, client_id, kind, due_date, send_date)
    )
  `);
  const { columns, indexes } = await correctionSchema(executor);
  for (const [name, definition] of Object.entries(correctionColumns)) {
    if (!columns.has(name)) await executor.query('ALTER TABLE subscription_events ADD COLUMN ' + name + ' ' + definition);
  }
  for (const [name, definition] of Object.entries(correctionIndexes)) {
    if (!indexes.has(name)) await executor.query('ALTER TABLE subscription_events ADD ' + definition);
  }
}
