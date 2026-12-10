/** @typedef {Pick<import('mysql2/promise').Connection, 'query'>} Queryable */
export const appLicenseMigrationName = '0012_annual_app_licenses';

/** @param {Queryable} db */
export async function hasAppLicenseSchema(db) {
  const [rows] = await db.query("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'device_app_licenses'");
  return Array.isArray(rows) && rows.length === 1;
}

/** @param {Queryable} db */
export async function applyAppLicenseSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS device_app_licenses (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      organization_id INT NOT NULL,
      client_id INT NOT NULL,
      device_id INT NOT NULL,
      app VARCHAR(191) NOT NULL,
      activated_on VARCHAR(10) NOT NULL,
      expires_on VARCHAR(10) NOT NULL,
      title_id INT,
      payment_method VARCHAR(16) NOT NULL DEFAULT '',
      created_at VARCHAR(35) NOT NULL,
      KEY idx_app_license_device (organization_id, device_id, activated_on),
      UNIQUE KEY idx_app_license_title (title_id),
      CONSTRAINT app_license_title_fk FOREIGN KEY (title_id) REFERENCES financial_transactions(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}
