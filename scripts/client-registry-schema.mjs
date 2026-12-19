export const clientRegistryMigrationName = 'client_registry_codes';

const batchSize = 250;

/** @typedef {Pick<import('mysql2/promise').Connection, 'query'>} RegistryQuery */
/** @typedef {Pick<import('mysql2/promise').Connection, 'query' | 'beginTransaction' | 'commit' | 'rollback'>} RegistryConnection */

/** @param {RegistryQuery} connection */
export async function hasClientRegistrySchema(connection) {
  const [[row]] = await connection.query(
    'SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?)',
    ['client_registry_sequences', 'client_registry_codes'],
  );
  return Number(row.total) === 2;
}

/** @param {RegistryQuery} connection */
export async function applyClientRegistrySchema(connection) {
  await connection.query(
    'CREATE TABLE IF NOT EXISTS client_registry_sequences (' +
    'organization_id int NOT NULL PRIMARY KEY, last_code int unsigned NOT NULL DEFAULT 0, ' +
    'CONSTRAINT fk_client_registry_sequence_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE' +
    ') ENGINE=InnoDB',
  );
  await connection.query(
    'CREATE TABLE IF NOT EXISTS client_registry_codes (' +
    'client_id int NOT NULL PRIMARY KEY, organization_id int NOT NULL, code int unsigned NOT NULL, ' +
    'CONSTRAINT uq_client_registry_org_code UNIQUE (organization_id, code), ' +
    'CONSTRAINT fk_client_registry_code_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE' +
    ') ENGINE=InnoDB',
  );
}

/** @param {RegistryQuery} connection @param {number} organizationId */
export async function readClientRegistryCodes(connection, organizationId) {
  const [rows] = await connection.query(
    'SELECT client_id, code FROM client_registry_codes WHERE organization_id = ?',
    [organizationId],
  );
  /** @type {Map<number, number>} */
  const codes = new Map();
  for (const row of rows) codes.set(row.client_id, row.code);
  return codes;
}

/** @param {RegistryQuery} connection @param {number} organizationId */
export async function hasUnnumberedClients(connection, organizationId) {
  const [rows] = await connection.query(
    'SELECT 1 FROM clients c LEFT JOIN client_registry_codes r ON r.client_id = c.id ' +
    'WHERE c.organization_id = ? AND r.client_id IS NULL LIMIT 1',
    [organizationId],
  );
  return rows.length > 0;
}

/** @param {RegistryQuery} transaction @param {number} organizationId */
async function lockSequence(transaction, organizationId) {
  await transaction.query(
    'INSERT INTO client_registry_sequences (organization_id, last_code) VALUES (?, 0) ON DUPLICATE KEY UPDATE last_code = last_code',
    [organizationId],
  );
  const [[row]] = await transaction.query(
    'SELECT last_code FROM client_registry_sequences WHERE organization_id = ? FOR UPDATE',
    [organizationId],
  );
  return Number(row.last_code);
}

/** @param {RegistryQuery} transaction @param {number} organizationId @param {number} code */
async function saveSequence(transaction, organizationId, code) {
  await transaction.query('UPDATE client_registry_sequences SET last_code = ? WHERE organization_id = ?', [code, organizationId]);
}

/**
 * Number previously unassigned records in original primary-key order while the
 * tenant's counter is locked. Published codes are never rewritten.
 * @param {RegistryQuery} transaction @param {number} organizationId @param {number} lastCode
 */
async function numberUnassignedClients(transaction, organizationId, lastCode) {
  let afterId = 0;
  let code = lastCode;
  for (;;) {
    const [rows] = await transaction.query(
      'SELECT c.id FROM clients c LEFT JOIN client_registry_codes r ON r.client_id = c.id ' +
      'WHERE c.organization_id = ? AND c.id > ? AND r.client_id IS NULL ' +
      'ORDER BY c.id LIMIT ' + batchSize,
      [organizationId, afterId],
    );
    if (rows.length === 0) break;
    // Lock existing clients, not the gaps in the code index shared by other tenants.
    const [lockedClients] = await transaction.query(
      'SELECT id FROM clients WHERE organization_id = ? AND id IN (?) ORDER BY id FOR UPDATE',
      [organizationId, rows.map(row => row.id)],
    );
    if (lockedClients.length) {
      const assignments = lockedClients.map(row => [row.id, organizationId, ++code]);
      await transaction.query('INSERT INTO client_registry_codes (client_id, organization_id, code) VALUES ?', [assignments]);
    }
    afterId = rows.at(-1).id;
    if (rows.length < batchSize) break;
  }
  return code;
}

/**
 * For the migration and for customers saved by an old instance during a rollout.
 * @param {RegistryConnection} connection @param {number} organizationId
 */
export async function backfillClientRegistry(connection, organizationId) {
  await connection.beginTransaction();
  try {
    const lastCode = await lockSequence(connection, organizationId);
    const assignedCode = await numberUnassignedClients(connection, organizationId, lastCode);
    if (assignedCode !== lastCode) await saveSequence(connection, organizationId, assignedCode);
    await connection.commit();
    return assignedCode - lastCode;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

/** @param {RegistryConnection} connection */
export async function backfillAllClientRegistries(connection) {
  const [rows] = await connection.query(
    'SELECT DISTINCT c.organization_id FROM clients c LEFT JOIN client_registry_codes r ON r.client_id = c.id ' +
    'WHERE r.client_id IS NULL ORDER BY c.organization_id',
  );
  let assigned = 0;
  for (const row of rows) assigned += await backfillClientRegistry(connection, row.organization_id);
  return assigned;
}

/**
 * Reserve and persist the number within the same transaction as the new client.
 * A failed registration rolls back the reservation. Deleting a saved client
 * removes its mapping via the foreign key but leaves the tenant's counter intact.
 * @param {RegistryQuery} transaction @param {number} organizationId
 */
export async function reserveClientRegistryCode(transaction, organizationId) {
  const code = (await lockSequence(transaction, organizationId)) + 1;
  await saveSequence(transaction, organizationId, code);
  return code;
}

/** @param {RegistryQuery} transaction @param {number} organizationId @param {number} clientId @param {number} code */
export async function saveClientRegistryCode(transaction, organizationId, clientId, code) {
  await transaction.query(
    'INSERT INTO client_registry_codes (client_id, organization_id, code) VALUES (?, ?, ?)',
    [clientId, organizationId, code],
  );
}
