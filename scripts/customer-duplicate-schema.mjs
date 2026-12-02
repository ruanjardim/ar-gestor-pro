export const schemaMigrationsLock = 'ar_gestor_pro_schema_migrations';

/** @typedef {Pick<import('mysql2/promise').Connection, 'query'>} SchemaConnection */

/** @param {SchemaConnection} connection */
export async function readCustomerDuplicateSchema(connection) {
  const [rows] = await connection.query(`
    SELECT
      EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'clients' AND COLUMN_NAME = 'whatsapp'
      ) AS whatsapp_ready,
      EXISTS (
        SELECT 1 FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'client_duplicate_decisions'
      ) AS decisions_ready
  `);
  const [state] = /** @type {Array<{ whatsapp_ready?: number, decisions_ready?: number }>} */ (rows);
  return {
    whatsapp: Number(state?.whatsapp_ready) === 1,
    decisions: Number(state?.decisions_ready) === 1,
  };
}

/** @param {SchemaConnection} connection */
export async function applyCustomerDuplicateSchema(connection) {
  const state = await readCustomerDuplicateSchema(connection);
  if (!state.whatsapp) {
    await connection.query(`
      ALTER TABLE clients
      ADD COLUMN whatsapp varchar(40) NOT NULL DEFAULT '' AFTER phone
    `);
  }
  if (!state.decisions) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS client_duplicate_decisions (
        id int AUTO_INCREMENT NOT NULL,
        organization_id int NOT NULL,
        user_id int,
        client_id int,
        decision varchar(40) NOT NULL,
        risk varchar(16) NOT NULL,
        conflict_client_ids text NOT NULL,
        reasons text NOT NULL,
        justification varchar(500) NOT NULL DEFAULT '',
        created_at varchar(35) NOT NULL,
        CONSTRAINT client_duplicate_decisions_id PRIMARY KEY (id),
        CONSTRAINT client_duplicate_decisions_user_id_users_id_fk
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL ON UPDATE NO ACTION,
        CONSTRAINT client_duplicate_decisions_client_id_clients_id_fk
          FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL ON UPDATE NO ACTION,
        INDEX idx_client_duplicate_decisions_org (organization_id),
        INDEX idx_client_duplicate_decisions_client (client_id),
        INDEX idx_client_duplicate_decisions_created (created_at)
      )
    `);
  }
}
