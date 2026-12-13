export const efiPixMigrationName = '0017_efi_pix';

const tables = {
  efi_pix_charges: `
    id int AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL, environment varchar(12) NOT NULL,
    client_id int NOT NULL, client_name varchar(191) NOT NULL, account_id int NOT NULL,
    due_date varchar(10) NOT NULL, billing_revision int NOT NULL, expected_cents bigint NOT NULL,
    open_due_date varchar(10), txid char(32) NOT NULL, key_digest char(64) NOT NULL, location_id int,
    state varchar(16) NOT NULL, pix_code varchar(1024), qr_image text, expires_at varchar(35) NOT NULL,
    created_at varchar(35) NOT NULL, updated_at varchar(35) NOT NULL, next_check_at varchar(35) NOT NULL,
    last_checked_at varchar(35), result varchar(240) NOT NULL DEFAULT '',
    UNIQUE INDEX idx_efi_charge_txid (txid),
    UNIQUE INDEX idx_efi_charge_open (organization_id, environment, client_id, open_due_date),
    INDEX idx_efi_charge_list (organization_id, environment, id),
    INDEX idx_efi_charge_poll (organization_id, environment, next_check_at, id)`,
  efi_pix_payments: `
    id int AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL, environment varchar(12) NOT NULL,
    charge_id int NOT NULL, e2e_id char(32) NOT NULL, gross_cents bigint NOT NULL, fee_cents bigint,
    fee_source varchar(16), paid_at varchar(35) NOT NULL, state varchar(16) NOT NULL,
    receipt_id int, fee_id int, recorded_at varchar(35) NOT NULL, updated_at varchar(35) NOT NULL,
    reason varchar(240) NOT NULL DEFAULT '',
    UNIQUE INDEX idx_efi_payment_bank (environment, e2e_id),
    UNIQUE INDEX idx_efi_payment_receipt (receipt_id),
    INDEX idx_efi_payment_charge (organization_id, charge_id, id),
    INDEX idx_efi_payment_list (organization_id, environment, id)`,
  efi_pix_webhook_events: `
    id int AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL, environment varchar(12) NOT NULL,
    txid char(32) NOT NULL, e2e_id char(32) NOT NULL, fee_cents bigint,
    attempts int NOT NULL DEFAULT 0, done boolean NOT NULL DEFAULT false,
    received_at varchar(35) NOT NULL, next_attempt_at varchar(35) NOT NULL,
    UNIQUE INDEX idx_efi_webhook_payment (environment, e2e_id),
    INDEX idx_efi_webhook_pending (organization_id, environment, done, next_attempt_at, id)`,
};

export async function hasEfiPixSchema(db) {
  const [[row]] = await db.query(
    'SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)',
    [Object.keys(tables)],
  );
  return Number(row?.total) === Object.keys(tables).length;
}

export async function applyEfiPixSchema(db) {
  for (const [name, definition] of Object.entries(tables)) {
    await db.query('CREATE TABLE IF NOT EXISTS ' + name + ' (' + definition + ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
  }
}
