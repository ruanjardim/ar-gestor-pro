export const whatsappCollectionMigrationName = '0016_whatsapp_collections';

const statements = {
  whatsapp_collection_settings: `
    organization_id int PRIMARY KEY, enabled boolean NOT NULL DEFAULT false,
    enabled_at varchar(35), rules text NOT NULL, approved_templates text NOT NULL,
    phone_number_id varchar(32), business_account_id varchar(32), verified_at varchar(35),
    display_phone varchar(40), connection_digest varchar(64), last_job_at varchar(35), retry_after_at varchar(35),
    UNIQUE INDEX idx_wa_collection_sender (phone_number_id)`,
  whatsapp_collection_contacts: `
    organization_id int NOT NULL, client_id int NOT NULL, phone varchar(15) NOT NULL,
    automatic boolean NOT NULL DEFAULT false, automatic_since varchar(35), consent_at varchar(35) NOT NULL, revoked_at varchar(35),
    PRIMARY KEY (organization_id, client_id), INDEX idx_wa_collection_contact_phone (organization_id, phone)`,
  whatsapp_collection_consents: `
    id int AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL, client_id int NOT NULL,
    phone varchar(15) NOT NULL, action varchar(16) NOT NULL, evidence varchar(300) NOT NULL,
    actor_id int, recorded_at varchar(35) NOT NULL,
    INDEX idx_wa_collection_consent_history (organization_id, client_id, id)`,
  whatsapp_collection_messages: `
    id int AUTO_INCREMENT PRIMARY KEY, organization_id int NOT NULL, client_id int NOT NULL,
    event_key varchar(96) NOT NULL, kind varchar(16) NOT NULL, due_date varchar(10), payment_id int,
    scheduled_for varchar(16) NOT NULL, next_attempt_at varchar(35) NOT NULL DEFAULT '',
    state varchar(16) NOT NULL DEFAULT 'scheduled', attempts int NOT NULL DEFAULT 0,
    correlation_id varchar(36), provider_message_id varchar(191), phone_number_id varchar(32),
    business_account_id varchar(32), recipient varchar(15), template_name varchar(120),
    amount_cents bigint, requested_by int, reason varchar(240) NOT NULL DEFAULT '',
    created_at varchar(35) NOT NULL, updated_at varchar(35) NOT NULL, provider_status_at varchar(35),
    UNIQUE INDEX idx_wa_collection_event (organization_id, event_key),
    UNIQUE INDEX idx_wa_collection_callback (correlation_id),
    UNIQUE INDEX idx_wa_collection_provider (provider_message_id),
    INDEX idx_wa_collection_queue (organization_id, state, scheduled_for, next_attempt_at, id),
    INDEX idx_wa_collection_history (organization_id, client_id, id)`,
};

export async function hasWhatsAppCollectionSchema(db) {
  const tables = Object.keys(statements);
  const [[row]] = await db.query(
    'SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)',
    [tables],
  );
  return Number(row?.total) === tables.length;
}

export async function applyWhatsAppCollectionSchema(db) {
  for (const [name, body] of Object.entries(statements)) {
    await db.query(`CREATE TABLE IF NOT EXISTS ${name} (${body}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  }
}
