import { sql } from 'drizzle-orm';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { parseLegacyClientDevices } from '@/lib/client-device';
import { runWithCustomerDuplicateLock } from '@/lib/customer-duplicate-lock';
import { applyCustomerDuplicateSchema, readCustomerDuplicateSchema, schemaMigrationsLock } from '../scripts/customer-duplicate-schema.mjs';
import { applyClientRegistrySchema, backfillClientRegistry, hasClientRegistrySchema, hasUnnumberedClients, readClientRegistryCodes } from '../scripts/client-registry-schema.mjs';
import { applySubscriptionBillingSchema, hasSubscriptionBillingSchema } from '../scripts/subscription-billing-schema.mjs';
import { applyBillingPushSchema, hasBillingPushSchema } from '../scripts/billing-push-schema.mjs';
import { applyEnterpriseFinanceSchema, hasEnterpriseFinanceSchema } from '../scripts/enterprise-finance-schema.mjs';
import { applyAppLicenseSchema, hasAppLicenseSchema } from '../scripts/app-license-schema.mjs';
import { applyNotificationReadSchema, hasNotificationReadSchema } from '../scripts/notification-read-schema.mjs';
import { applyFinanceDocumentSchema, hasFinanceDocumentSchema } from '../scripts/finance-document-schema.mjs';
import { applyOperationalNotificationSchema, hasOperationalNotificationSchema } from '../scripts/operational-notification-schema.mjs';
import { applyWhatsAppCollectionSchema, hasWhatsAppCollectionSchema } from '../scripts/whatsapp-collection-schema.mjs';
import * as schema from './schema';

export { CustomerDuplicateLockTimeoutError } from '@/lib/customer-duplicate-lock';

const globalDatabase = globalThis as unknown as {
  arGestorMySqlPool?: Pool;
  arGestorClientDevicesSchema?: Promise<boolean>;
  arGestorLegacyDevicesMigration?: Promise<number>;
  arGestorClientPhonesSchema?: Promise<boolean>;
  arGestorLegacyPhonesMigration?: Promise<number>;
  arGestorFinancialPlanningSchema?: Promise<boolean>;
  arGestorCustomerDuplicateSchema?: Promise<boolean>;
  arGestorClientRegistrySchema?: Promise<boolean>;
  arGestorClientWhatsappAvailable?: boolean;
  arGestorSubscriptionBillingSchema?: Promise<boolean>;
  arGestorBillingPushSchema?: Promise<boolean>;
  arGestorEnterpriseFinanceSchema?: Promise<boolean>;
  arGestorAppLicenseSchema?: Promise<boolean>;
  arGestorNotificationReadSchema?: Promise<boolean>;
  arGestorFinanceDocumentSchema?: Promise<boolean>;
  arGestorOperationalNotificationSchema?: Promise<boolean>;
  arGestorWhatsAppCollectionSchema?: Promise<boolean>;
};

const clientDevicesSchemaSql = `
  CREATE TABLE IF NOT EXISTS client_devices (
    id int AUTO_INCREMENT NOT NULL,
    organization_id int NOT NULL,
    client_id int NOT NULL,
    tv varchar(191) NOT NULL DEFAULT '',
    app varchar(191) NOT NULL DEFAULT '',
    mac_address varchar(17),
    device varchar(191) NOT NULL DEFAULT '',
    location varchar(191) NOT NULL DEFAULT '',
    sort_order int NOT NULL DEFAULT 0,
    created_at varchar(35) NOT NULL,
    CONSTRAINT client_devices_id PRIMARY KEY (id),
    CONSTRAINT idx_client_devices_org_mac UNIQUE (organization_id, mac_address),
    CONSTRAINT client_devices_client_id_clients_id_fk
      FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    INDEX idx_client_devices_client (client_id),
    INDEX idx_client_devices_organization (organization_id)
  )
`;

const clientPhonesSchemaSql = `
  CREATE TABLE IF NOT EXISTS client_phones (
    id int AUTO_INCREMENT NOT NULL,
    organization_id int NOT NULL,
    client_id int NOT NULL,
    label varchar(50) NOT NULL DEFAULT '',
    phone varchar(40) NOT NULL,
    sort_order int NOT NULL DEFAULT 0,
    created_at varchar(35) NOT NULL,
    CONSTRAINT client_phones_id PRIMARY KEY (id),
    CONSTRAINT idx_client_phones_client_phone UNIQUE (client_id, phone),
    CONSTRAINT client_phones_client_id_clients_id_fk
      FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    INDEX idx_client_phones_client (client_id),
    INDEX idx_client_phones_organization (organization_id)
  )
`;

function getPool() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!globalDatabase.arGestorMySqlPool) {
    const host = process.env.DB_HOST;
    const database = process.env.DB_NAME;
    const user = process.env.DB_USER;
    const password = process.env.DB_PASSWORD;
    if (!databaseUrl && (!host || !database || !user || !password)) {
      throw new Error('O banco MySQL ainda não foi configurado. Defina DATABASE_URL ou DB_HOST, DB_NAME, DB_USER e DB_PASSWORD na Hostinger.');
    }
    globalDatabase.arGestorMySqlPool = mysql.createPool({
      ...(databaseUrl ? { uri: databaseUrl } : {
        host,
        port: Number(process.env.DB_PORT || 3306),
        database,
        user,
        password,
      }),
      connectionLimit: 5,
      enableKeepAlive: true,
      waitForConnections: true,
    });
  }
  return globalDatabase.arGestorMySqlPool;
}

export type Database = MySql2Database<typeof schema>;

export function getDb(): Database {
  return drizzle(getPool(), { schema, mode: 'default' });
}

export function ensureBillingPushSchema() {
  globalDatabase.arGestorBillingPushSchema ??= (async () => {
    const pool = getPool();
    if (await hasBillingPushSchema(pool)) return true;
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 5) AS acquired', [schemaMigrationsLock]);
      if (Number(rows[0]?.acquired) !== 1) return false;
      await applyBillingPushSchema(connection);
      return true;
    } finally {
      connection.destroy();
    }
  })().catch(() => {
    console.error('[billing-push] Não foi possível preparar as tabelas de notificações.');
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorBillingPushSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorBillingPushSchema;
}

async function withJobLock<T>(name: string, work: (db: Database) => Promise<T>) {
  const connection = await getPool().getConnection();
  try {
    const [rows] = await connection.query<LockRow[]>("SELECT GET_LOCK(CONCAT(?, ':', SHA1(DATABASE())), 0) AS acquired", [name]);
    if (Number(rows[0]?.acquired) !== 1) return null;
    return await work(drizzle(connection, { schema, mode: 'default' }));
  } finally {
    connection.destroy();
  }
}

export function withBillingPushJobLock<T>(work: (db: Database) => Promise<T>) {
  return withJobLock('ar_billing_push', work);
}

export function withWhatsAppCollectionJobLock<T>(work: (db: Database) => Promise<T>) {
  return withJobLock('ar_whatsapp_collections', work);
}

export async function clientWhatsappSelection() {
  if (!globalDatabase.arGestorClientWhatsappAvailable) {
    try {
      const state = await readCustomerDuplicateSchema(getPool());
      globalDatabase.arGestorClientWhatsappAvailable = state.whatsapp;
    } catch {
      return sql<string>`''`;
    }
  }
  return globalDatabase.arGestorClientWhatsappAvailable ? schema.clients.whatsapp : sql<string>`''`;
}

async function prepareCustomerDuplicateSchema() {
  const pool = getPool();
  const state = await readCustomerDuplicateSchema(pool);
  globalDatabase.arGestorClientWhatsappAvailable = state.whatsapp;
  if (state.whatsapp && state.decisions) return true;

  // Next.js can start directly on hosting providers without running the package start script.
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 5) AS acquired', [schemaMigrationsLock]);
    if (Number(rows[0]?.acquired) !== 1) return false;
    try {
      await applyCustomerDuplicateSchema(connection);
      globalDatabase.arGestorClientWhatsappAvailable = true;
      return true;
    } finally {
      await connection.query('SELECT RELEASE_LOCK(?)', [schemaMigrationsLock]);
    }
  } finally {
    // Closing the connection also releases an advisory lock after a partial failure.
    connection.destroy();
  }
}

export async function ensureCustomerDuplicateSchema() {
  globalDatabase.arGestorCustomerDuplicateSchema ??= prepareCustomerDuplicateSchema()
    .catch((error: unknown) => {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      console.error('[database] Não foi possível preparar a detecção de duplicidades.', code ?? '');
      return false;
    })
    .then((ready) => {
      if (!ready) globalDatabase.arGestorCustomerDuplicateSchema = undefined;
      return ready;
    });
  return globalDatabase.arGestorCustomerDuplicateSchema;
}

export function ensureClientRegistrySchema() {
  globalDatabase.arGestorClientRegistrySchema ??= (async () => {
    const pool = getPool();
    if (!await hasClientRegistrySchema(pool)) await applyClientRegistrySchema(pool);
    return true;
  })().catch((error: unknown) => {
    globalDatabase.arGestorClientRegistrySchema = undefined;
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    console.error('[database] Não foi possível preparar os códigos cadastrais.', code ?? '');
    return false;
  });
  return globalDatabase.arGestorClientRegistrySchema;
}

export async function loadClientRegistryCodes(organizationId: number, clientIds: readonly number[]) {
  if (!clientIds.length || !await ensureClientRegistrySchema()) return new Map<number, number>();
  const pool = getPool();
  const codes = await readClientRegistryCodes(pool, organizationId);
  if (clientIds.every(id => codes.has(id))) return codes;
  await backfillOrganizationRegistry(organizationId);
  return readClientRegistryCodes(pool, organizationId);
}

async function backfillOrganizationRegistry(organizationId: number) {
  const connection = await getPool().getConnection();
  try {
    await backfillClientRegistry(connection, organizationId);
  } finally {
    connection.release();
  }
}

export async function prepareClientRegistryForCreate(organizationId: number) {
  if (!await ensureClientRegistrySchema()) return false;
  if (await hasUnnumberedClients(getPool(), organizationId)) await backfillOrganizationRegistry(organizationId);
  return true;
}

export async function ensureClientDevicesSchema() {
  if (!globalDatabase.arGestorClientDevicesSchema) {
    globalDatabase.arGestorClientDevicesSchema = (async () => {
      try {
        await getPool().query(clientDevicesSchemaSql);
        const [locationColumns] = await getPool().query<RowDataPacket[]>(`
          SELECT 1
          FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'client_devices'
            AND COLUMN_NAME = 'location'
          LIMIT 1
        `);
        if (!locationColumns.length) {
          await getPool().query(`
            ALTER TABLE client_devices
            ADD COLUMN location varchar(191) NOT NULL DEFAULT '' AFTER device
          `);
        }
        return true;
      } catch (error) {
        globalDatabase.arGestorClientDevicesSchema = undefined;
        console.error('[database] Não foi possível preparar client_devices:', error instanceof Error ? error.message : error);
        return false;
      }
    })();
  }
  return globalDatabase.arGestorClientDevicesSchema;
}

export async function ensureClientPhonesSchema() {
  if (!globalDatabase.arGestorClientPhonesSchema) {
    globalDatabase.arGestorClientPhonesSchema = (async () => {
      try {
        await getPool().query(clientPhonesSchemaSql);
        return true;
      } catch (error) {
        globalDatabase.arGestorClientPhonesSchema = undefined;
        console.error('[database] Não foi possível preparar client_phones:', error instanceof Error ? error.message : error);
        return false;
      }
    })();
  }
  return globalDatabase.arGestorClientPhonesSchema;
}

export async function ensureFinancialPlanningSchema() {
  if (!globalDatabase.arGestorFinancialPlanningSchema) {
    globalDatabase.arGestorFinancialPlanningSchema = (async () => {
      try {
        const [columns] = await getPool().query<RowDataPacket[]>(`
          SELECT COLUMN_NAME
          FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'financial_transactions'
            AND COLUMN_NAME IN ('status', 'settled_date')
        `);
        const names = new Set(columns.map((column) => String(column.COLUMN_NAME)));
        if (!names.has('status')) {
          await getPool().query(`
            ALTER TABLE financial_transactions
            ADD COLUMN status varchar(24) NOT NULL DEFAULT 'realized' AFTER transaction_date
          `);
        }
        if (!names.has('settled_date')) {
          await getPool().query(`
            ALTER TABLE financial_transactions
            ADD COLUMN settled_date varchar(10) NULL AFTER status
          `);
        }
        await getPool().query(`
          UPDATE financial_transactions
          SET settled_date = transaction_date
          WHERE status = 'realized' AND settled_date IS NULL
        `);
        const [indexes] = await getPool().query<RowDataPacket[]>(`
          SELECT 1
          FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'financial_transactions'
            AND INDEX_NAME = 'idx_financial_transactions_org_status'
          LIMIT 1
        `);
        if (!indexes.length) {
          await getPool().query(`
            ALTER TABLE financial_transactions
            ADD INDEX idx_financial_transactions_org_status (organization_id, status)
          `);
        }
        return true;
      } catch (error) {
        globalDatabase.arGestorFinancialPlanningSchema = undefined;
        console.error('[database] Não foi possível preparar o planejamento financeiro:', error instanceof Error ? error.message : error);
        return false;
      }
    })();
  }
  return globalDatabase.arGestorFinancialPlanningSchema;
}

async function prepareSubscriptionBillingSchema() {
  const pool = getPool();
  if (await hasSubscriptionBillingSchema(pool)) return true;
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 5) AS acquired', [schemaMigrationsLock]);
    if (Number(rows[0]?.acquired) !== 1) return false;
    await applySubscriptionBillingSchema(connection);
    return true;
  } finally {
    // A disconnected session releases its migration lock even after partial DDL.
    connection.destroy();
  }
}

export function ensureSubscriptionBillingSchema() {
  globalDatabase.arGestorSubscriptionBillingSchema ??= prepareSubscriptionBillingSchema().catch((error: unknown) => {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
    console.error('[database] Não foi possível preparar assinaturas.', code);
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorSubscriptionBillingSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorSubscriptionBillingSchema;
}

export function ensureEnterpriseFinanceSchema() {
  globalDatabase.arGestorEnterpriseFinanceSchema ??= (async () => {
    const pool = getPool();
    if (await hasEnterpriseFinanceSchema(pool)) return true;
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 10) AS acquired', [schemaMigrationsLock]);
      if (Number(rows[0]?.acquired) !== 1) return false;
      await applyEnterpriseFinanceSchema(connection);
      return true;
    } finally {
      connection.destroy();
    }
  })().catch((error: unknown) => {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
    console.error('[database] Não foi possível preparar a gestão financeira.', code);
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorEnterpriseFinanceSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorEnterpriseFinanceSchema;
}

export function ensureAppLicenseSchema() {
  globalDatabase.arGestorAppLicenseSchema ??= (async () => {
    const pool = getPool();
    if (await hasAppLicenseSchema(pool)) return true;
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 10) AS acquired', [schemaMigrationsLock]);
      if (Number(rows[0]?.acquired) !== 1) return false;
      await applyAppLicenseSchema(connection);
      return true;
    } finally { connection.destroy(); }
  })().catch(() => {
    console.error('[database] Não foi possível preparar as licenças de aplicativos.');
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorAppLicenseSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorAppLicenseSchema;
}

export function ensureNotificationReadSchema() {
  globalDatabase.arGestorNotificationReadSchema ??= (async () => {
    const pool = getPool();
    if (await hasNotificationReadSchema(pool)) return true;
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 5) AS acquired', [schemaMigrationsLock]);
      if (Number(rows[0]?.acquired) !== 1) return false;
      await applyNotificationReadSchema(connection);
      return true;
    } finally { connection.destroy(); }
  })().catch(() => {
    console.error('[database] Não foi possível preparar o registro de leitura das notificações.');
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorNotificationReadSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorNotificationReadSchema;
}

export function ensureFinanceDocumentSchema() {
  globalDatabase.arGestorFinanceDocumentSchema ??= (async () => {
    if (!await ensureEnterpriseFinanceSchema()) return false;
    const pool = getPool();
    if (await hasFinanceDocumentSchema(pool)) return true;
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 5) AS acquired', [schemaMigrationsLock]);
      if (Number(rows[0]?.acquired) !== 1) return false;
      await applyFinanceDocumentSchema(connection);
      return true;
    } finally { connection.destroy(); }
  })().catch(() => {
    console.error('[database] Não foi possível preparar os comprovantes digitalizados.');
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorFinanceDocumentSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorFinanceDocumentSchema;
}

export function ensureOperationalNotificationSchema() {
  globalDatabase.arGestorOperationalNotificationSchema ??= (async () => {
    if (!await ensureBillingPushSchema()) return false;
    const pool = getPool();
    if (await hasOperationalNotificationSchema(pool)) return true;
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 5) AS acquired', [schemaMigrationsLock]);
      if (Number(rows[0]?.acquired) !== 1) return false;
      await applyOperationalNotificationSchema(connection);
      return true;
    } finally { connection.destroy(); }
  })().catch(() => {
    console.error('[database] Não foi possível preparar a fila das notificações operacionais.');
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorOperationalNotificationSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorOperationalNotificationSchema;
}

export function ensureWhatsAppCollectionSchema() {
  globalDatabase.arGestorWhatsAppCollectionSchema ??= (async () => {
    const pool = getPool();
    if (await hasWhatsAppCollectionSchema(pool)) return true;
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 5) AS acquired', [schemaMigrationsLock]);
      if (Number(rows[0]?.acquired) !== 1) return false;
      await applyWhatsAppCollectionSchema(connection);
      return true;
    } finally { connection.destroy(); }
  })().catch(() => {
    console.error('[database] Não foi possível preparar a Central de Cobranças.');
    return false;
  }).then(ready => {
    if (!ready) globalDatabase.arGestorWhatsAppCollectionSchema = undefined;
    return ready;
  });
  return globalDatabase.arGestorWhatsAppCollectionSchema;
}

export class ClientBillingLockTimeoutError extends Error {
  constructor() {
    super('Outra operação desta assinatura está em andamento. Tente novamente.');
  }
}

async function lockClientBilling<T>(connection: PoolConnection, organizationId: number, clientId: number, callback: () => Promise<T>) {
  const name = `ar_gestor_billing_${organizationId}_${clientId}`;
  const [rows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 8) AS acquired', [name]);
  if (Number(rows[0]?.acquired) !== 1) throw new ClientBillingLockTimeoutError();
  try {
    return await callback();
  } finally {
    const [released] = await connection.query<LockRow[]>('SELECT RELEASE_LOCK(?) AS acquired', [name]).catch(() => []);
    if (Number(released?.[0]?.acquired) !== 1) connection.destroy();
  }
}

export async function withClientBillingLock<T>(organizationId: number, clientId: number, callback: (db: Database) => Promise<T>) {
  const connection = await getPool().getConnection();
  try {
    return await lockClientBilling(connection, organizationId, clientId, () => callback(drizzle(connection, { schema, mode: 'default' })));
  } finally {
    connection.release();
  }
}

export async function withCustomerDuplicateLock<T>(
  organizationId: number,
  callback: (db: Database, connection: PoolConnection) => Promise<T>,
  clientId?: number | null,
) {
  const connection = await getPool().getConnection();
  let reusable = true;
  try {
    return await runWithCustomerDuplicateLock({
      organizationId,
      acquire: async (lockName) => {
        const [lockRows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
        return Number(lockRows[0]?.acquired) === 1;
      },
      release: async (lockName) => {
        try {
          const [rows] = await connection.query<LockRow[]>('SELECT RELEASE_LOCK(?) AS acquired', [lockName]);
          if (Number(rows[0]?.acquired) !== 1) reusable = false;
        } catch {
          reusable = false;
        }
      },
      callback: () => {
        const run = () => callback(drizzle(connection, { schema, mode: 'default' }), connection);
        return clientId == null ? run() : lockClientBilling(connection, organizationId, clientId, run);
      },
    });
  } finally {
    if (reusable) connection.release();
    else connection.destroy();
  }
}

type LegacyClientRow = RowDataPacket & {
  id: number;
  organization_id: number;
  observation: string;
};

type LegacyClientPhoneRow = RowDataPacket & {
  id: number;
  organization_id: number;
  phone: string;
};

type LockRow = RowDataPacket & { acquired: number };

export async function migrateLegacyClientDevices() {
  if (!globalDatabase.arGestorLegacyDevicesMigration) {
    globalDatabase.arGestorLegacyDevicesMigration = (async () => {
      if (!await ensureClientDevicesSchema()) return 0;
      const connection = await getPool().getConnection();
      let lockAcquired = false;
      try {
        const [lockRows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 30) AS acquired', ['ar_gestor_pro_legacy_devices']);
        lockAcquired = Number(lockRows[0]?.acquired) === 1;
        if (!lockAcquired) return 0;

        const [clients] = await connection.query<LegacyClientRow[]>(`
          SELECT c.id, c.organization_id, c.observation
          FROM clients c
          WHERE c.observation <> ''
            AND NOT EXISTS (SELECT 1 FROM client_devices d WHERE d.client_id = c.id)
        `);

        let inserted = 0;
        const createdAt = new Date().toISOString();
        for (const client of clients) {
          const devices = parseLegacyClientDevices(client.observation);
          for (const [sortOrder, device] of devices.entries()) {
            try {
              const [result] = await connection.execute<ResultSetHeader>(`
                INSERT INTO client_devices
                  (organization_id, client_id, tv, app, mac_address, device, location, sort_order, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              `, [client.organization_id, client.id, device.tv, device.app, device.macAddress || null, device.device, device.location, sortOrder, createdAt]);
              inserted += result.affectedRows;
            } catch (error) {
              const duplicateMac = typeof error === 'object' && error !== null && 'code' in error && error.code === 'ER_DUP_ENTRY';
              if (!duplicateMac || !device.macAddress) throw error;
              const [result] = await connection.execute<ResultSetHeader>(`
                INSERT INTO client_devices
                  (organization_id, client_id, tv, app, mac_address, device, location, sort_order, created_at)
                VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
              `, [client.organization_id, client.id, device.tv, device.app, device.device, device.location, sortOrder, createdAt]);
              inserted += result.affectedRows;
            }
          }
        }
        console.log(`[database] ${inserted} dispositivo(s) antigo(s) organizado(s).`);
        return inserted;
      } catch (error) {
        globalDatabase.arGestorLegacyDevicesMigration = undefined;
        console.error('[database] Falha ao organizar dispositivos antigos:', error instanceof Error ? error.message : error);
        return 0;
      } finally {
        if (lockAcquired) await connection.query('SELECT RELEASE_LOCK(?)', ['ar_gestor_pro_legacy_devices']);
        connection.release();
      }
    })();
  }
  return globalDatabase.arGestorLegacyDevicesMigration;
}

export async function migrateLegacyClientPhones() {
  if (!globalDatabase.arGestorLegacyPhonesMigration) {
    globalDatabase.arGestorLegacyPhonesMigration = (async () => {
      if (!await ensureClientPhonesSchema()) return 0;
      const connection = await getPool().getConnection();
      let lockAcquired = false;
      try {
        const [lockRows] = await connection.query<LockRow[]>('SELECT GET_LOCK(?, 30) AS acquired', ['ar_gestor_pro_legacy_phones']);
        lockAcquired = Number(lockRows[0]?.acquired) === 1;
        if (!lockAcquired) return 0;

        const [clients] = await connection.query<LegacyClientPhoneRow[]>(`
          SELECT c.id, c.organization_id, c.phone
          FROM clients c
          WHERE c.phone <> ''
            AND NOT EXISTS (SELECT 1 FROM client_phones p WHERE p.client_id = c.id)
        `);
        const createdAt = new Date().toISOString();
        let inserted = 0;
        for (const client of clients) {
          const [result] = await connection.execute<ResultSetHeader>(`
            INSERT IGNORE INTO client_phones
              (organization_id, client_id, label, phone, sort_order, created_at)
            VALUES (?, ?, 'Principal', ?, 0, ?)
          `, [client.organization_id, client.id, client.phone, createdAt]);
          inserted += result.affectedRows;
        }
        return inserted;
      } catch (error) {
        globalDatabase.arGestorLegacyPhonesMigration = undefined;
        console.error('[database] Falha ao organizar telefones antigos:', error instanceof Error ? error.message : error);
        return 0;
      } finally {
        if (lockAcquired) await connection.query('SELECT RELEASE_LOCK(?)', ['ar_gestor_pro_legacy_phones']);
        connection.release();
      }
    })();
  }
  return globalDatabase.arGestorLegacyPhonesMigration;
}
