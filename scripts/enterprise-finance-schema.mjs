/** @typedef {Pick<import('mysql2/promise').Connection, 'query'>} Queryable */

export const enterpriseFinanceMigrationName = '0011_enterprise_financial_management';
export const financeAccountArchiveMigrationName = '0019_finance_account_archiving';

/** @param {Queryable} executor */
async function hasAccountArchiveColumn(executor) {
  const [rows] = await executor.query(`
    SELECT COLUMN_NAME FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_accounts' AND COLUMN_NAME = 'archived_at'
  `);
  return Array.isArray(rows) && rows.length === 1;
}

/** @param {Queryable} executor */
export async function hasEnterpriseFinanceSchema(executor) {
  const [rows] = await executor.query(`
    SELECT TABLE_NAME FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (
      'finance_accounts', 'finance_classifications', 'finance_operations', 'finance_entry_details', 'finance_receipts'
    )
  `);
  return Array.isArray(rows) && rows.length === 5 && await hasAccountArchiveColumn(executor);
}

/** @param {Queryable} executor */
export async function applyEnterpriseFinanceSchema(executor) {
  // Additive by design. Older releases can still read the original ledger and subscription history.
  await executor.query(`
    CREATE TABLE IF NOT EXISTS finance_accounts (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      organization_id INT NOT NULL,
      name VARCHAR(100) NOT NULL,
      kind VARCHAR(12) NOT NULL,
      archived_at VARCHAR(35) NULL,
      UNIQUE KEY idx_finance_account_name (organization_id, name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  if (!await hasAccountArchiveColumn(executor)) {
    await executor.query('ALTER TABLE finance_accounts ADD COLUMN archived_at VARCHAR(35) NULL');
  }
  await executor.query(`
    CREATE TABLE IF NOT EXISTS finance_classifications (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      organization_id INT NOT NULL,
      kind VARCHAR(16) NOT NULL,
      name VARCHAR(100) NOT NULL,
      financial_type VARCHAR(24) NOT NULL DEFAULT '',
      parent_id INT NOT NULL DEFAULT 0,
      reference VARCHAR(191) NOT NULL DEFAULT '',
      UNIQUE KEY idx_finance_classification_name (organization_id, kind, financial_type, parent_id, name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await executor.query(`
    CREATE TABLE IF NOT EXISTS finance_operations (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      organization_id INT NOT NULL,
      request_id VARCHAR(36) NOT NULL,
      request_hash VARCHAR(64) NOT NULL,
      action VARCHAR(24) NOT NULL,
      target_transaction_id INT,
      created_at VARCHAR(35) NOT NULL,
      UNIQUE KEY idx_finance_operation_request (organization_id, request_id),
      CONSTRAINT fin_operation_entry_fk FOREIGN KEY (target_transaction_id) REFERENCES financial_transactions(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await executor.query(`
    CREATE TABLE IF NOT EXISTS finance_entry_details (
      transaction_id INT NOT NULL PRIMARY KEY,
      organization_id INT NOT NULL,
      operation_id INT NULL,
      account_id INT NULL,
      category_id INT NULL,
      cost_center_id INT NULL,
      supplier_id INT NULL,
      issue_date VARCHAR(10),
      competence_date VARCHAR(10),
      obligation_id INT NULL,
      reverses_id INT NULL,
      principal_cents BIGINT NOT NULL DEFAULT 0,
      interest_cents BIGINT NOT NULL DEFAULT 0,
      penalty_cents BIGINT NOT NULL DEFAULT 0,
      discount_cents BIGINT NOT NULL DEFAULT 0,
      cancelled_on VARCHAR(10),
      reconciled_on VARCHAR(10),
      reconciliation_reference VARCHAR(191),
      KEY idx_finance_details_obligation (organization_id, obligation_id),
      UNIQUE KEY idx_finance_reversal_target (reverses_id),
      CONSTRAINT fin_details_entry_fk FOREIGN KEY (transaction_id) REFERENCES financial_transactions(id),
      CONSTRAINT fin_details_operation_fk FOREIGN KEY (operation_id) REFERENCES finance_operations(id),
      CONSTRAINT fin_details_account_fk FOREIGN KEY (account_id) REFERENCES finance_accounts(id),
      CONSTRAINT fin_details_category_fk FOREIGN KEY (category_id) REFERENCES finance_classifications(id),
      CONSTRAINT fin_details_center_fk FOREIGN KEY (cost_center_id) REFERENCES finance_classifications(id),
      CONSTRAINT fin_details_supplier_fk FOREIGN KEY (supplier_id) REFERENCES finance_classifications(id),
      CONSTRAINT fin_details_obligation_fk FOREIGN KEY (obligation_id) REFERENCES financial_transactions(id),
      CONSTRAINT fin_details_reversal_fk FOREIGN KEY (reverses_id) REFERENCES financial_transactions(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await executor.query(`
    CREATE TABLE IF NOT EXISTS finance_receipts (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      organization_id INT NOT NULL,
      transaction_id INT NOT NULL,
      name VARCHAR(191) NOT NULL,
      mime VARCHAR(64) NOT NULL,
      sha256 VARCHAR(64) NOT NULL,
      bytes MEDIUMBLOB NOT NULL,
      UNIQUE KEY idx_finance_receipt_hash (organization_id, transaction_id, sha256),
      CONSTRAINT fin_receipt_entry_fk FOREIGN KEY (transaction_id) REFERENCES financial_transactions(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}
