import { and, desc, eq, gte, like, lt, lte, or, sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { clients, financeClassifications, financeDocumentDetails, financeFiscalDocumentEvents, financeFiscalDocumentLinks, financeFiscalDocuments, financeReceipts, financialTransactions, users } from '@/db/schema';
import type { SessionUser } from '@/lib/auth';
import { FinanceError } from '@/lib/finance-actions';
import { readCents } from '@/lib/enterprise-finance';
import { documentTaxId, validDocumentDate, type DocumentFields, type DocumentInstallment } from '@/lib/finance-document-fields';
import type { DocumentUpload } from '@/lib/finance-document-file';
import { emptyFiscalDocument, fiscalIdentityLabels, fiscalItemLabels, fiscalPartyLabels, fiscalTotalLabels, maxFiscalItems,
  validFiscalAccessKey, validFiscalTaxId, type FiscalDocument } from '@/lib/finance-fiscal-fields';
import type { FinanceTx } from '@/lib/finance-ledger';

const documents = financeFiscalDocuments;
const links = financeFiscalDocumentLinks;
const events = financeFiscalDocumentEvents;
const legacy = financeDocumentDetails;
export type FiscalStatus = 'pending' | 'archived' | 'linked';
export type FiscalReview = { fields: DocumentFields; installments: DocumentInstallment[]; fiscal: FiscalDocument };
export const fiscalStatusLabels: Record<FiscalStatus, string> = { pending: 'Pendente de revisão', archived: 'Arquivado', linked: 'Vinculado' };

function readGroup<T extends Record<string, string>>(input: unknown, labels: T): Partial<Record<keyof T, string>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  return Object.fromEntries(Object.keys(labels).flatMap(key => {
    const value = source[key];
    const limit = key === 'notes' ? 500 : key === 'description' || key === 'address' ? 300 : 180;
    if (typeof value !== 'string' || !value.trim()) return [];
    if (value.trim().length > limit) throw new FinanceError('Reduza o tamanho de um campo fiscal antes de salvar.');
    return [[key, value.trim()]];
  })) as Partial<Record<keyof T, string>>;
}

export function readFiscalReview(input: unknown): FiscalDocument {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return emptyFiscalDocument();
  const raw = input as Record<string, unknown>;
  const items = Array.isArray(raw.items) ? raw.items : [];
  if (items.length > maxFiscalItems) throw new FinanceError('Cada documento aceita até 200 produtos ou serviços.');
  return {
    identity: readGroup(raw.identity, fiscalIdentityLabels), issuer: readGroup(raw.issuer, fiscalPartyLabels),
    recipient: readGroup(raw.recipient, fiscalPartyLabels), totals: readGroup(raw.totals, fiscalTotalLabels),
    items: items.map(item => readGroup(item, fiscalItemLabels)).filter(item => Object.keys(item).length > 0),
  };
}

export function fiscalScope(org: number, id: number) {
  return and(eq(documents.organizationId, org), eq(documents.id, id));
}

export async function fiscalForUpdate(tx: FinanceTx, org: number, id: number | null, revision: unknown) {
  if (!id) return null;
  const [row] = await tx.select({ id: documents.id, revision: documents.revision, status: documents.status, receiptId: documents.receiptId,
    sha256: documents.sha256, categoryId: documents.categoryId, clientId: documents.clientId, costCenterId: documents.costCenterId,
  }).from(documents).where(fiscalScope(org, id)).limit(1).for('update');
  if (!row) throw new FinanceError('Documento fiscal não encontrado.', 404);
  if (row.revision !== Number(revision)) throw new FinanceError('O documento foi alterado. Abra-o novamente antes de salvar.', 409);
  return row;
}

export async function checkFiscalIdentity(tx: FinanceTx, org: number, upload: DocumentUpload, review: FiscalReview, currentId: number | null) {
  const { fields, fiscal } = review;
  const tax = documentTaxId(fiscal.issuer.taxId || fields.taxId);
  const series = fiscal.identity.series?.toUpperCase() ?? '';
  const number = fields.number.toUpperCase();
  const hasKey = validFiscalAccessKey(fields.accessKey);
  const identity = hasKey ? fields.accessKey : fields.pixId && fields.kind === 'pix' ? 'pix:' + fields.pixId
    : ['invoice', 'coupon', 'service'].includes(fields.kind) && validFiscalTaxId(tax) && number && validDocumentDate(fields.issueDate)
      ? [fields.kind, tax, series, fields.issueDate.slice(0, 4), number].join(':') : null;
  const [duplicate] = await tx.select({ id: documents.id }).from(documents).where(and(eq(documents.organizationId, org),
    currentId ? sql`${documents.id} <> ${currentId}` : undefined,
    or(eq(documents.sha256, upload.sha256), identity ? eq(documents.uniqueFiscalKey, identity) : undefined),
  )).limit(1);
  if (duplicate) throw new FinanceError('O documento já está na Central de Documentos Fiscais. Abra o registro existente.', 409);
  return identity;
}

export async function persistFiscalReview(tx: FinanceTx, user: SessionUser, input: {
  current: Awaited<ReturnType<typeof fiscalForUpdate>>; upload: DocumentUpload; review: FiscalReview;
  identity: string | null; status: FiscalStatus; action: string; at: string; receiptId: number | null;
  transactionIds: number[]; options: { categoryId: number | null; costCenterId: number | null; clientId: number | null };
}) {
  const { current, upload, review, identity, status, action, at, receiptId, transactionIds, options } = input;
  const { organizationId } = user;
  const { fields, fiscal, installments } = review;
  const { items, ...fiscalFields } = fiscal;
  const snapshot = JSON.stringify({ fields, fiscal: fiscalFields, installments, status, ...options });
  const values = {
    status, kind: fields.kind, direction: fields.direction, name: upload.name, mime: upload.mime,
    sha256: upload.sha256, uniqueFiscalKey: identity, issueDate: fields.issueDate, amountCents: readCents(fields.total),
    taxId: fields.taxId, number: fields.number, party: fields.party, accessKey: fields.accessKey, receiptId, ...options,
    fields: snapshot, items: JSON.stringify(items), revision: (current?.revision ?? 0) + 1, updatedAt: at,
    bytes: receiptId ? null : upload.bytes,
  };
  let documentId = current?.id;
  if (documentId) await tx.update(documents).set(values).where(fiscalScope(organizationId, documentId));
  else {
    const [row] = await tx.insert(documents).values({ organizationId, ...values, addedBy: user.id, addedAt: at }).$returningId();
    documentId = row.id;
  }
  if (transactionIds.length) await tx.insert(links).values(transactionIds.map(transactionId => ({ organizationId, documentId: documentId!, transactionId })));
  await tx.insert(events).values({
    organizationId, documentId: documentId!, revision: values.revision, actorId: user.id, action, at, snapshot, items: values.items,
  });
  return documentId;
}

const projection = {
  id: documents.id, status: documents.status, name: documents.name, kind: documents.kind, direction: documents.direction,
  issueDate: documents.issueDate, party: documents.party, taxId: documents.taxId, number: documents.number, accessKey: documents.accessKey,
  amountCents: documents.amountCents, revision: documents.revision, updatedAt: documents.updatedAt, addedAt: documents.addedAt,
  clientId: documents.clientId, categoryId: documents.categoryId, costCenterId: documents.costCenterId,
};

const pattern = (value: string) => '%' + value.trim().slice(0, 120).replace(/[!%_]/g, '!$&') + '%';
const contains = (column: Parameters<typeof like>[0], value: string) => sql`${column} LIKE ${pattern(value)} ESCAPE '!'`;
const searchValue = (params: URLSearchParams, key: string) => (params.get(key) ?? '').trim().slice(0, 120);
const searchId = (params: URLSearchParams, key: string) => /^\d{1,10}$/.test(searchValue(params, key)) ? Number(params.get(key)) : null;

export async function listFiscalDocuments(user: SessionUser, params: URLSearchParams) {
  const db = getDb();
  const org = user.organizationId;
  const after = searchId(params, 'before');
  const term = searchValue(params, 'q');
  const product = searchValue(params, 'product');
  const kind = searchValue(params, 'kind');
  const status = searchValue(params, 'status');
  const direction = searchValue(params, 'direction');
  const finance = searchValue(params, 'financial');
  const start = searchValue(params, 'from');
  const end = searchValue(params, 'until');
  const min = readCents(searchValue(params, 'min'));
  const max = readCents(searchValue(params, 'max'));
  const classification = searchId(params, 'category');
  const costCenter = searchId(params, 'center');
  const client = searchId(params, 'client');
  const legacyOnly = params.get('legacy') === '1';
  const pageSize = params.get('export') === '1' ? 500 : 30;
  if (legacyOnly) {
    const rows = await db.select({ receiptId: legacy.receiptId, status: sql<string>`'linked'`, name: financeReceipts.name,
      party: sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${legacy.reviewedFields}, '$.party'))`, number: legacy.documentNumber,
      taxId: legacy.taxId, accessKey: legacy.accessKey, issueDate: sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${legacy.reviewedFields}, '$.issueDate'))`,
      amountCents: sql<number>`ROUND(${financialTransactions.amount} * 100)`, kind: sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${legacy.reviewedFields}, '$.kind'))`,
      updatedAt: legacy.updatedAt,
    }).from(legacy).innerJoin(financeReceipts, and(eq(financeReceipts.id, legacy.receiptId), eq(financeReceipts.organizationId, org)))
      .innerJoin(financialTransactions, and(eq(financialTransactions.id, financeReceipts.transactionId), eq(financialTransactions.organizationId, org)))
      .leftJoin(documents, and(eq(documents.receiptId, legacy.receiptId), eq(documents.organizationId, org)))
      .where(and(eq(legacy.organizationId, org), sql`${documents.id} IS NULL`, after ? lt(legacy.receiptId, after) : undefined,
        term ? or(contains(legacy.taxId, term.replace(/[./-]/g, '')), contains(legacy.documentNumber, term),
          contains(legacy.accessKey, term), contains(financeReceipts.name, term)) : undefined,
      )).orderBy(desc(legacy.receiptId)).limit(pageSize + 1);
    return { rows: rows.slice(0, pageSize), next: rows.length > pageSize ? rows[pageSize - 1].receiptId : null };
  }
  const rows = await db.select({ ...projection, ...(params.get('export') === '1' ? { items: documents.items } : {}) })
    .from(documents).leftJoin(clients, and(eq(clients.id, documents.clientId), eq(clients.organizationId, org)))
    .where(and(eq(documents.organizationId, org), after ? lt(documents.id, after) : undefined,
      term ? or(contains(documents.party, term), contains(clients.name, term), contains(documents.name, term),
        contains(documents.taxId, documentTaxId(term) || term), contains(documents.number, term), contains(documents.accessKey, term.replace(/\s/g, '')),
        sql`JSON_SEARCH(${documents.fields}, 'one', ${pattern(term)}, '!', '$.fiscal.issuer.name', '$.fiscal.recipient.name', '$.fiscal.recipient.taxId') IS NOT NULL`) : undefined,
      product ? sql`JSON_SEARCH(${documents.items}, 'one', ${pattern(product)}, '!', '$[*].code', '$[*].description') IS NOT NULL` : undefined,
      kind ? eq(documents.kind, kind) : undefined, status ? eq(documents.status, status) : undefined, direction ? eq(documents.direction, direction) : undefined,
      validDocumentDate(start) ? gte(documents.issueDate, start) : undefined, validDocumentDate(end) ? lte(documents.issueDate, end) : undefined,
      min !== null ? gte(documents.amountCents, min) : undefined, max !== null ? lte(documents.amountCents, max) : undefined,
      classification ? eq(documents.categoryId, classification) : undefined, costCenter ? eq(documents.costCenterId, costCenter) : undefined,
      client ? eq(documents.clientId, client) : undefined,
      finance === 'unlinked' ? sql`${documents.receiptId} IS NULL`
        : ['planned', 'realized', 'cancelled'].includes(finance) ? sql`EXISTS (
          SELECT 1 FROM ${links} INNER JOIN ${financialTransactions} ON ${financialTransactions.id} = ${links.transactionId}
          AND ${financialTransactions.organizationId} = ${org} AND ${financialTransactions.status} = ${finance}
          WHERE ${links.organizationId} = ${org} AND ${links.documentId} = ${documents.id})` : undefined,
    )).orderBy(desc(documents.id)).limit(pageSize + 1);
  return { rows: rows.slice(0, pageSize), next: rows.length > pageSize ? rows[pageSize - 1].id : null };
}

export async function getFiscalDocument(user: SessionUser, id: number) {
  const db = getDb();
  const org = user.organizationId;
  const [row] = await db.select({ ...projection, mime: documents.mime, snapshot: documents.fields, items: documents.items, addedBy: users.name })
    .from(documents).leftJoin(users, and(eq(users.id, documents.addedBy), eq(users.organizationId, org)))
    .where(fiscalScope(org, id)).limit(1);
  if (!row) throw new FinanceError('Documento fiscal não encontrado.', 404);
  const [history, transactions] = await Promise.all([
    db.select({ revision: events.revision, action: events.action, at: events.at, actor: users.name })
      .from(events).leftJoin(users, and(eq(users.id, events.actorId), eq(users.organizationId, org)))
      .where(and(eq(events.organizationId, org), eq(events.documentId, id))).orderBy(desc(events.revision)).limit(100),
    db.select({ id: financialTransactions.id, status: financialTransactions.status, description: financialTransactions.description,
      amount: financialTransactions.amount, date: financialTransactions.transactionDate })
      .from(links).innerJoin(financialTransactions, and(eq(financialTransactions.id, links.transactionId), eq(financialTransactions.organizationId, org)))
      .where(and(eq(links.organizationId, org), eq(links.documentId, id))),
  ]);
  const { snapshot, items, ...metadata } = row;
  const review = JSON.parse(snapshot) as FiscalReview;
  return { ...metadata, fields: review.fields, installments: review.installments, fiscal: { ...review.fiscal, items: JSON.parse(items) as FiscalDocument['items'] }, history, transactions };
}

export async function getFiscalRevision(user: SessionUser, id: number, revision: number) {
  const [row] = await getDb().select({ snapshot: events.snapshot, items: events.items }).from(events).where(and(
    eq(events.organizationId, user.organizationId), eq(events.documentId, id), eq(events.revision, revision),
  )).limit(1);
  if (!row) throw new FinanceError('Versão do documento não encontrada.', 404);
  const review = JSON.parse(row.snapshot) as FiscalReview;
  return { ...review, fiscal: { ...review.fiscal, items: JSON.parse(row.items) as FiscalDocument['items'] } };
}

export async function getFiscalOriginal(user: SessionUser, id: number) {
  const [row] = await getDb().select({
    name: documents.name, mime: documents.mime,
    bytes: sql<Buffer>`COALESCE(${documents.bytes}, ${financeReceipts.bytes})`,
  }).from(documents).leftJoin(financeReceipts, and(eq(financeReceipts.id, documents.receiptId), eq(financeReceipts.organizationId, user.organizationId)))
    .where(fiscalScope(user.organizationId, id)).limit(1);
  if (!row?.bytes) throw new FinanceError('Original do documento não encontrado.', 404);
  return row;
}

export async function verifyFiscalClassifications(tx: FinanceTx, org: number, options: {
  categoryId: number | null; costCenterId: number | null; clientId: number | null;
}) {
  for (const [id, kind] of [[options.categoryId, 'category'], [options.costCenterId, 'cost_center']] as const) {
    if (!id) continue;
    const [row] = await tx.select({ id: financeClassifications.id }).from(financeClassifications).where(and(
      eq(financeClassifications.organizationId, org), eq(financeClassifications.id, id), eq(financeClassifications.kind, kind),
    )).limit(1);
    if (!row) throw new FinanceError('A classificação informada não pertence à empresa.', 404);
  }
  if (options.clientId) {
    const [row] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.organizationId, org), eq(clients.id, options.clientId))).limit(1);
    if (!row) throw new FinanceError('Cliente não encontrado.', 404);
  }
}
