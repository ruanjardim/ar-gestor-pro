export const financeDocumentMigrationName = '0014_finance_documents';

export async function hasFinanceDocumentSchema(db) {
  const [rows] = await db.query(
    'SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    ['finance_document_details'],
  );
  return rows.length > 0;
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
}
