export const notificationReadMigrationName = '0013_notification_reads';

/** @param {Pick<import('mysql2/promise').Connection, 'query'>} db */
export async function hasNotificationReadSchema(db) {
  const [rows] = await db.query("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notification_reads'");
  return Array.isArray(rows) && rows.length === 1;
}

/** @param {Pick<import('mysql2/promise').Connection, 'query'>} db */
export async function applyNotificationReadSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS notification_reads (
      organization_id INT NOT NULL,
      user_id INT NOT NULL,
      notification_key VARCHAR(100) NOT NULL,
      read_at VARCHAR(35) NOT NULL,
      PRIMARY KEY (organization_id, user_id, notification_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}
