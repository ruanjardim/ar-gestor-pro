export const financeDocumentMigrationName = '0014_finance_documents';
export const fiscalCatalogMigrationName = '0018_finance_fiscal_catalog';

export async function hasFinanceDocumentSchema(db) {
  const [rows] = await db.query(
    "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('finance_document_details', 'finance_fiscal_documents', 'finance_fiscal_document_events', 'finance_fiscal_document_links')",
  );
  return rows.length === 4;
}

export async function applyFinanceDocumentSchema(db) {
  const [indexes] = await db.query(
    'SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
    ['finance_receipts', 'idx_finance_receipt_org_sha'],
  );
  if (!indexes.length) {
    await db.query('ALTER TABLE finance_receipts ADD INDEX idx_finance_receipt_org_sha (organization_id, sha256)');
  }
  await db.query(
    'CREATE TABLE IF NOT EXISTS finance_document_details (' +
    'receipt_id int NOT NULL PRIMARY KEY, organization_id int NOT NULL, tax_id varchar(14) NOT NULL, ' +
    'document_number varchar(40) NOT NULL, access_key varchar(44) NOT NULL, pix_id varchar(64) NOT NULL, ' +
    'reviewed_fields TEXT NOT NULL, added_by int NULL, added_at varchar(35) NOT NULL, ' +
    'updated_by int NULL, updated_at varchar(35) NOT NULL, ' +
    'INDEX idx_finance_document_access (organization_id, access_key), ' +
    'INDEX idx_finance_document_pix (organization_id, pix_id), ' +
    'INDEX idx_finance_document_number (organization_id, document_number), ' +
    'FOREIGN KEY (receipt_id) REFERENCES finance_receipts (id) ON DELETE CASCADE, ' +
    'FOREIGN KEY (added_by) REFERENCES users (id) ON DELETE SET NULL, ' +
    'FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  );
  await db.query(`
    CREATE TABLE IF NOT EXISTS finance_fiscal_documents (
      id int NOT NULL AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL,
      receipt_id int NULL, status varchar(16) NOT NULL, kind varchar(16) NOT NULL,
      direction varchar(12) NOT NULL, name varchar(191) NOT NULL, mime varchar(64) NOT NULL,
      sha256 varchar(64) NOT NULL, unique_fiscal_key varchar(128), issue_date varchar(10) NOT NULL,
      amount_cents bigint, tax_id varchar(14) NOT NULL, document_number varchar(40) NOT NULL,
      party varchar(150) NOT NULL, access_key varchar(44) NOT NULL, category_id int, cost_center_id int, client_id int,
      fields TEXT NOT NULL, items MEDIUMTEXT NOT NULL, bytes MEDIUMBLOB, revision int NOT NULL,
      added_by int, added_at varchar(35) NOT NULL, updated_at varchar(35) NOT NULL,
      UNIQUE INDEX idx_fiscal_org_file (organization_id, sha256),
      UNIQUE INDEX idx_fiscal_org_identity (organization_id, unique_fiscal_key),
      INDEX idx_fiscal_org_issue (organization_id, issue_date, id),
      FOREIGN KEY (receipt_id) REFERENCES finance_receipts (id),
      FOREIGN KEY (added_by) REFERENCES users (id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS finance_fiscal_document_events (
      id int NOT NULL AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL,
      document_id int NOT NULL, revision int NOT NULL, actor_id int,
      action varchar(24) NOT NULL, created_at varchar(35) NOT NULL, snapshot TEXT NOT NULL, items MEDIUMTEXT NOT NULL,
      UNIQUE INDEX idx_fiscal_event_revision (organization_id, document_id, revision),
      FOREIGN KEY (document_id) REFERENCES finance_fiscal_documents (id),
      FOREIGN KEY (actor_id) REFERENCES users (id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS finance_fiscal_document_links (
      id int NOT NULL AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL, document_id int NOT NULL, transaction_id int NOT NULL,
      UNIQUE INDEX idx_fiscal_document_title (organization_id, document_id, transaction_id),
      INDEX idx_fiscal_link_title (organization_id, transaction_id),
      FOREIGN KEY (document_id) REFERENCES finance_fiscal_documents (id),
      FOREIGN KEY (transaction_id) REFERENCES financial_transactions (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}
