import { and, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import { getDb, type Database } from '@/db';
import { clients, financeClassifications, financeDocumentDetails, financeEntryDetails, financeFiscalDocuments, financeReceipts, financialTransactions, users } from '@/db/schema';
import type { SessionUser } from '@/lib/auth';
import { applyDocumentLedgerAction, createDocumentSupplier, FinanceError, lockFinanceOrganization, saveFinanceOperation } from '@/lib/finance-actions';
import { documentKinds, documentModes, documentPaymentProofMessage, documentPixRecordedMessage, documentTaxId,
  emptyDocumentFields, isDocumentCashOperation, needsDocumentPaymentProof, validDocumentDate,
  type DocumentFields, type DocumentInspection, type DocumentMatch, type DocumentMode, type StoredFinanceDocument } from '@/lib/finance-document-fields';
import type { DocumentUpload } from '@/lib/finance-document-file';
import { parseBoletoCode } from '@/lib/finance-document-boleto';
import type { FinanceTx } from '@/lib/finance-ledger';
import { ledgerCents, maxFinanceCents, readCents } from '@/lib/enterprise-finance';
import { paymentMethods } from '@/lib/subscription-billing';
import { checkFiscalIdentity, fiscalForUpdate, persistFiscalReview, readFiscalReview, verifyFiscalClassifications } from '@/lib/finance-fiscal-catalog';
import { validFiscalAccessKey, validFiscalTaxId } from '@/lib/finance-fiscal-fields';

type Body = Record<string, unknown>;
type FinanceReader = Database | FinanceTx;
const ledger = financialTransactions;
const receipts = financeReceipts;
const details = financeDocumentDetails;
const documentTypes = ['income', 'expense', 'cost', 'investment'];
const text = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
export const mayDeleteFinanceDocument = (user: SessionUser) => user.role === 'master' || user.platformAdmin;

export function documentId(value: unknown, optional = false) {
  if (optional && (value === '' || value === null || value === undefined)) return null;
  const id = Number(value);
  if (!['number', 'string'].includes(typeof value) || (typeof value === 'string' && !/^\d+$/.test(value))
    || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) throw new FinanceError('Identificador inválido.');
  return id;
}

const fieldsLimits: Record<keyof DocumentFields, number> = {
  kind: 16, direction: 12, party: 150, taxId: 22, issueDate: 10, movementDate: 10, dueDate: 10,
  total: 24, discount: 24, interest: 24, penalty: 24, description: 240, number: 40, accessKey: 60, method: 45, pixId: 64,
  digitableLine: 64, barcode: 64,
};

function readFields(value: unknown, final = false): DocumentFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FinanceError('Revise os dados do documento.');
  const input = value as Body;
  const fields = { ...emptyDocumentFields };
  for (const key of Object.keys(fields) as (keyof DocumentFields)[]) {
    const raw = input[key];
    if (final && typeof raw === 'string' && raw.trim().length > fieldsLimits[key]) throw new FinanceError('Reduza o tamanho dos dados do documento.');
    Object.assign(fields, { [key]: text(raw, fieldsLimits[key]) });
  }
  const kind = Object.hasOwn(documentKinds, fields.kind) ? fields.kind : '';
  const direction = documentTypes.includes(fields.direction) ? fields.direction : '';
  const taxId = documentTaxId(fields.taxId);
  const key = fields.accessKey.replace(/\s/g, '');
  const barcode = parseBoletoCode(fields.barcode);
  const line = parseBoletoCode(fields.digitableLine);
  if (final) {
    if (fields.taxId && !taxId) throw new FinanceError('Confira o CPF ou CNPJ do documento.');
    if (fields.accessKey && !/^\d{44}$/.test(key)) throw new FinanceError('A chave da nota fiscal deve ter 44 dígitos.');
    if (fields.pixId && !/^[A-Za-z0-9-]{1,64}$/.test(fields.pixId)) throw new FinanceError('Confira o identificador da transação PIX.');
    if ((fields.barcode && !barcode) || (fields.digitableLine && !line) || (barcode && line && barcode.barcode !== line.barcode)) {
      throw new FinanceError('Confira a linha digitável e o código de barras do boleto.');
    }
    if ([fields.issueDate, fields.movementDate, fields.dueDate].some(date => date && !validDocumentDate(date))) throw new FinanceError('Confira as datas do documento.');
    if ([fields.total, fields.discount, fields.interest, fields.penalty].some(amount => amount && readCents(amount) === null)) {
      throw new FinanceError('Informe valores em reais com até duas casas decimais.');
    }
  }
  const boleto = barcode ?? line;
  return { ...fields, kind, direction, taxId, accessKey: /^\d{44}$/.test(key) ? key : '', pixId: fields.pixId.toUpperCase(),
    barcode: boleto?.barcode ?? '', digitableLine: boleto?.digitableLine ?? '' };
}

function readInstallments(value: unknown) {
  if (!Array.isArray(value) || value.length > 60) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const number = text(item.number, 40);
    const date = text(item.dueDate, 10);
    const amount = text(item.total, 24);
    const dueDate = validDocumentDate(date) ? date : '';
    const total = amount && readCents(amount) !== null ? amount : '';
    return number || dueDate || total ? [{ number, dueDate, total }] : [];
  });
}

function normalizeName(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function historicalChoice(values: (number | null)[]) {
  const counts = new Map<number, number>();
  for (const id of values) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  const ordered = [...counts].sort((a, b) => b[1] - a[1]);
  return ordered[0] && ordered[0][1] !== ordered[1]?.[1] ? ordered[0][0] : null;
}

async function documentSuppliers(db: FinanceReader, organizationId: number, fields: DocumentFields) {
  if (!fields.taxId && !fields.party) return [];
  const suppliers = await db.select({ id: financeClassifications.id, name: financeClassifications.name, reference: financeClassifications.reference })
    .from(financeClassifications).where(and(eq(financeClassifications.organizationId, organizationId), eq(financeClassifications.kind, 'supplier')));
  const matchingTax = fields.taxId ? suppliers.filter(row => documentTaxId(row.reference) === fields.taxId) : [];
  return matchingTax.length ? matchingTax : suppliers.filter(row => (
    Boolean(fields.party) && normalizeName(row.name) === normalizeName(fields.party)
    && (!fields.taxId || !documentTaxId(row.reference))
  ));
}

const matchColumns = { id: ledger.id, description: ledger.description, amount: ledger.amount, date: ledger.transactionDate, status: ledger.status };
async function findMatches(db: FinanceReader, organizationId: number, fields: DocumentFields, sha256: string, replacedId: number | null): Promise<DocumentMatch[]> {
  const number = fields.number.toUpperCase();
  const documentClauses = [
    fields.accessKey ? eq(details.accessKey, fields.accessKey) : undefined,
    fields.pixId ? eq(details.pixId, fields.pixId) : undefined,
    number ? eq(details.documentNumber, number) : undefined,
  ];
  const amount = readCents(fields.total);
  const dates = [...new Set([fields.movementDate, fields.dueDate, fields.issueDate].filter(validDocumentDate))];
  const e2eId = /^E\d{8}[A-Z0-9]{23}$/.test(fields.pixId) ? fields.pixId : '';
  const [exact, similar, amountDates, settledPix] = await Promise.all([
    db.select({ ...matchColumns, receiptId: receipts.id }).from(receipts)
      .innerJoin(ledger, and(eq(ledger.id, receipts.transactionId), eq(ledger.organizationId, organizationId)))
      .where(and(eq(receipts.organizationId, organizationId), eq(receipts.sha256, sha256)))
      .orderBy(desc(ledger.id)).limit(25),
    documentClauses.some(Boolean) ? db.select({
      ...matchColumns, receiptId: receipts.id, key: details.accessKey, pix: details.pixId,
      tax: details.taxId, fields: details.reviewedFields, number: details.documentNumber,
    }).from(details)
      .innerJoin(receipts, and(eq(receipts.id, details.receiptId), eq(receipts.organizationId, organizationId)))
      .innerJoin(ledger, and(eq(ledger.id, receipts.transactionId), eq(ledger.organizationId, organizationId)))
      .where(and(eq(details.organizationId, organizationId), or(...documentClauses)))
      .orderBy(desc(ledger.id)).limit(80) : [],
    amount && dates.length ? db.select({
      ...matchColumns, supplier: financeClassifications.name, supplierTax: financeClassifications.reference, customer: clients.name,
    }).from(ledger).leftJoin(financeEntryDetails, and(eq(financeEntryDetails.transactionId, ledger.id), eq(financeEntryDetails.organizationId, organizationId)))
      .leftJoin(financeClassifications, and(eq(financeClassifications.id, financeEntryDetails.supplierId), eq(financeClassifications.organizationId, organizationId)))
      .leftJoin(clients, and(eq(clients.id, ledger.clientId), eq(clients.organizationId, organizationId)))
      .where(and(eq(ledger.organizationId, organizationId), gte(ledger.amount, (amount - 0.5) / 100), lte(ledger.amount, (amount + 0.5) / 100),
        or(inArray(ledger.transactionDate, dates), inArray(ledger.settledDate, dates), inArray(financeEntryDetails.issueDate, dates)),
        fields.direction ? eq(ledger.type, fields.direction) : inArray(ledger.type, documentTypes)))
      .orderBy(desc(ledger.id)).limit(25) : [],
    e2eId ? db.select(matchColumns).from(financeEntryDetails)
      .innerJoin(ledger, and(eq(ledger.id, financeEntryDetails.transactionId), eq(ledger.organizationId, organizationId)))
      .where(and(eq(financeEntryDetails.organizationId, organizationId), eq(ledger.status, 'realized'), eq(ledger.type, 'income'),
        eq(sql`UPPER(${financeEntryDetails.reconciliationReference})`, 'EFÍ PIX ' + e2eId)))
      .limit(1) : [],
  ]);
  const matches = new Map<number, DocumentMatch>();
  const add = (row: Omit<DocumentMatch, 'reason' | 'exactFile'>, reason: string, exactFile = false) => {
    if (!matches.has(row.id)) {
      const { id, description, date, amount, status } = row;
      matches.set(id, { id, description, date, amount, status, reason, exactFile });
    }
  };
  for (const row of exact) if (row.receiptId !== replacedId) add(row, 'Arquivo idêntico', true);
  for (const row of similar) {
    if (row.receiptId === replacedId) continue;
    if (fields.accessKey && row.key === fields.accessKey) add(row, 'Mesma chave de nota fiscal');
    else if (fields.pixId && row.pix === fields.pixId) add(row, 'Mesmo identificador PIX');
    else if (number && row.number === number) {
      const ref = JSON.parse(row.fields) as DocumentFields;
      if ((fields.taxId && row.tax === fields.taxId) || (fields.party && normalizeName(ref.party) === normalizeName(fields.party))) add(row, 'Mesmo número e fornecedor ou beneficiário');
      else if (dates.includes(row.date) && amount === ledgerCents(row.amount)) add(row, 'Mesmo número, valor e data');
    }
  }
  for (const row of amountDates) {
    if (row.status === 'cancelled') continue;
    const name = normalizeName(fields.party);
    const identityMatches = fields.taxId && documentTaxId(row.supplierTax ?? '') === fields.taxId
      || name && [row.supplier, row.customer].some(value => normalizeName(value ?? '') === name);
    add(row, identityMatches ? 'Mesmo valor, data e fornecedor ou cliente' : 'Mesmo valor e data');
  }
  const [recorded] = settledPix;
  if (recorded) {
    const match = matches.get(recorded.id);
    matches.delete(recorded.id);
    return [{ ...recorded, reason: 'Pix já conciliado no Financeiro', exactFile: match?.exactFile ?? false, recordedPix: true },
      ...[...matches.values()].slice(0, 14)];
  }
  return [...matches.values()].slice(0, 15);
}

export async function inspectFinanceDocument(user: SessionUser, body: Body): Promise<DocumentInspection> {
  const fields = readFields(body.fields);
  const sha256 = text(body.sha256, 65);
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new FinanceError('Identificação do arquivo inválida.');
  const organizationId = user.organizationId;
  const db = getDb();
  const [matches, suppliers] = await Promise.all([
    findMatches(db, organizationId, fields, sha256, documentId(body.receiptId, true)),
    documentSuppliers(db, organizationId, fields),
  ]);
  const supplierId = suppliers.length === 1 ? suppliers[0].id : null;
  const fiscal = readFiscalReview(body.fiscal);
  const clientName = fiscal.recipient.name || fields.party;
  const recipientTaxId = documentTaxId(fiscal.recipient.taxId ?? '');
  const knownClient = fields.direction === 'income' && recipientTaxId ? await db.selectDistinct({ id: clients.id }).from(financeFiscalDocuments)
    .innerJoin(clients, and(eq(clients.id, financeFiscalDocuments.clientId), eq(clients.organizationId, organizationId)))
    .where(and(eq(financeFiscalDocuments.organizationId, organizationId), eq(financeFiscalDocuments.direction, 'income'),
      sql`REPLACE(REPLACE(REPLACE(JSON_UNQUOTE(JSON_EXTRACT(${financeFiscalDocuments.fields}, '$.fiscal.recipient.taxId')), '.', ''), '-', ''), '/', '') = ${recipientTaxId}`))
    .limit(2) : [];
  const clientOptions = knownClient.length || fields.direction !== 'income' || !clientName ? knownClient : await db.select({ id: clients.id }).from(clients)
    .where(and(eq(clients.organizationId, organizationId), eq(clients.name, clientName))).limit(2);
  const history = supplierId && fields.direction && fields.direction !== 'income'
    ? await db.select({
      categoryId: financeEntryDetails.categoryId, costCenterId: financeEntryDetails.costCenterId, accountId: financeEntryDetails.accountId,
    }).from(financeEntryDetails).innerJoin(ledger, and(eq(ledger.id, financeEntryDetails.transactionId), eq(ledger.organizationId, organizationId)))
      .where(and(eq(financeEntryDetails.organizationId, organizationId), eq(financeEntryDetails.supplierId, supplierId),
        eq(ledger.type, fields.direction), eq(ledger.status, 'realized')))
      .orderBy(desc(ledger.transactionDate), desc(ledger.id)).limit(40) : [];
  return {
    matches,
    suggestions: {
      supplierId,
      clientId: clientOptions.length === 1 ? clientOptions[0].id : null,
      categoryId: historicalChoice(history.map(row => row.categoryId)),
      costCenterId: historicalChoice(history.map(row => row.costCenterId)),
      accountId: historicalChoice(history.map(row => row.accountId)),
    },
  };
}

export class FinanceDocumentDuplicate extends FinanceError {
  constructor(public matches: DocumentMatch[], message = 'Há lançamentos semelhantes. Confira os registros antes de confirmar a operação.') {
    super(message, 409);
  }
}

function attachmentScope(org: number, receiptId: number) {
  return and(eq(receipts.organizationId, org), eq(receipts.id, receiptId));
}

export async function readStoredFinanceDocument(user: SessionUser, id: number): Promise<StoredFinanceDocument> {
  const author = alias(users, 'document_author');
  const editor = alias(users, 'document_editor');
  const org = user.organizationId;
  const [row] = await getDb().select({
    id: receipts.id, transactionId: receipts.transactionId, name: receipts.name, mime: receipts.mime, raw: details.reviewedFields,
    addedAt: details.addedAt, addedBy: author.name, updatedAt: details.updatedAt, updatedBy: editor.name,
  }).from(receipts).leftJoin(details, and(eq(details.receiptId, receipts.id), eq(details.organizationId, org)))
    .leftJoin(author, and(eq(author.id, details.addedBy), eq(author.organizationId, org)))
    .leftJoin(editor, and(eq(editor.id, details.updatedBy), eq(editor.organizationId, org)))
    .where(attachmentScope(org, id)).limit(1);
  if (!row) throw new FinanceError('Comprovante não encontrado.', 404);
  const { raw, ...rest } = row;
  const reviewed = raw ? JSON.parse(raw) : null;
  return { ...rest, fields: reviewed ? readFields(reviewed) : null, installments: readInstallments(reviewed?.installments),
    fiscal: reviewed?.fiscal ? readFiscalReview(reviewed.fiscal) : undefined,
    canDelete: mayDeleteFinanceDocument(user) };
}

export async function storeFinanceDocument(user: SessionUser, body: Body, upload: DocumentUpload, proof?: DocumentUpload) {
  if (body.confirmed !== true) throw new FinanceError('Confirme a inclusão do comprovante e a operação escolhida.');
  if (body.sha256 !== upload.sha256) throw new FinanceError('O arquivo mudou desde a conferência. Digitalize novamente.');
  const mode = text(body.mode, 20) as DocumentMode | 'edit';
  const onlyDocument = ['pending', 'archive', 'edit'].includes(mode);
  const fields = readFields(body.fields, mode !== 'pending');
  const installments = readInstallments(body.installments);
  const fiscal = readFiscalReview(body.fiscal);
  const review = { fields, installments, fiscal };
  const org = user.organizationId;
  const replacedId = documentId(body.receiptId, true);
  const fiscalId = documentId(body.fiscalId, true);
  const targetId = documentId(body.targetId, true);
  if ((!Object.hasOwn(documentModes, mode) && mode !== 'edit') || (replacedId && mode !== 'link') || (mode === 'edit' && !fiscalId)) throw new FinanceError('Selecione como usar o comprovante.');
  if ((mode === 'settle' || mode === 'link' || mode === 'linkPayment') && !targetId) throw new FinanceError('Selecione o lançamento.');
  if ((mode === 'schedule' || mode === 'postMovement') && targetId) throw new FinanceError('Uma nova movimentação não pode ter um lançamento de destino.');
  if (onlyDocument && targetId) throw new FinanceError('O arquivamento não altera movimentações financeiras.');
  if (isDocumentCashOperation(mode === 'edit' ? '' : mode)) {
    const original = Object.hasOwn(documentKinds, text(body.originalKind, 16)) ? text(body.originalKind, 16) as DocumentFields['kind'] : fields.kind;
    if ((fields.barcode || needsDocumentPaymentProof(fields.kind, upload.mime === 'application/xml')
      || needsDocumentPaymentProof(original)) && (!proof || proof.sha256 === upload.sha256 || proof.mime === 'application/xml'
      || body.proofConfirmed !== true)) throw new FinanceError(documentPaymentProofMessage);
    if (proof && (proof.sha256 === upload.sha256 || proof.mime === 'application/xml' || body.proofConfirmed !== true
      || !['pix', 'transfer', 'receipt', 'proof'].includes(String(body.proofType)))) {
      throw new FinanceError('Revise o comprovante separado e confirme que ele representa o pagamento.');
    }
    if (body.cashConfirmed !== true) throw new FinanceError('Confirme que o pagamento ou recebimento já ocorreu.');
  } else if (proof) throw new FinanceError('Inclua o comprovante separado apenas ao registrar ou baixar um pagamento.');
  const confirmedDuplicates = Array.isArray(body.confirmedDuplicates) && body.confirmedDuplicates.length <= 15
    ? body.confirmedDuplicates.map(value => documentId(value)!).sort((a, b) => a - b) : [];
  const reason = text(body.duplicateReason, 220);
  const options = {
    categoryId: documentId(body.categoryId, true), supplierId: documentId(body.supplierId, true),
    costCenterId: documentId(body.costCenterId, true), accountId: documentId(body.accountId, true),
    clientId: documentId(body.clientId, true), category: text(body.category, 100), competenceDate: text(body.competenceDate, 10),
  };
  const action = replacedId ? 'document_replace' : 'document_' + mode;
  const { barcode, digitableLine, ...legacyFields } = fields;
  const requestFields = barcode || digitableLine ? fields : legacyFields;
  const catalog = body.catalog === true || Boolean(fiscalId) || onlyDocument || mode === 'linkPayment';
  if (catalog && mode !== 'pending' && ['invoice', 'coupon', 'service'].includes(fields.kind)) {
    if (fields.accessKey && !validFiscalAccessKey(fields.accessKey)) throw new FinanceError('A chave da NF-e ou NFC-e não passou na conferência. Confira os dígitos no original.');
    const identities = [fields.taxId, fiscal.issuer.taxId, fiscal.recipient.taxId].filter(Boolean);
    if (identities.some(id => !validFiscalTaxId(documentTaxId(id!)))) throw new FinanceError('Confira os dígitos do CPF ou CNPJ no original.');
  }
  const proofFields = proof ? readFields({ ...fields, kind: body.proofType, pixId: body.proofPixId ?? '',
    number: '', accessKey: '', barcode: '', digitableLine: '' }, true) : null;
  const explicitParts = body.useInstallments === true;
  if (explicitParts && (mode !== 'schedule' || installments.length < 2
    || installments.some(part => !part.dueDate || !(readCents(part.total)! > 0))
    || installments.reduce((sum, part) => sum + (readCents(part.total) ?? 0), 0) !== readCents(fields.total)
    || new Set(installments.filter(part => part.number).map(part => part.number)).size !== installments.filter(part => part.number).length)) {
    throw new FinanceError('Confira os valores, vencimentos e números das parcelas. A soma precisa ser igual ao total do documento.');
  }
  return getDb().transaction(async tx => {
    await lockFinanceOrganization(tx, org);
    return saveFinanceOperation(tx, user, {
      action, requestId: body.requestId, targetId, replacedId, ...options, fields: requestFields, ...(installments.length ? { installments } : {}), confirmedDuplicates,
      reason, createSupplier: body.createSupplier === true, name: upload.name, sha256: upload.sha256,
      ...(proof ? { proof: { name: proof.name, sha256: proof.sha256, kind: proofFields?.kind, pixId: proofFields?.pixId } } : {}),
      ...(catalog ? { fiscal, fiscalId, revision: body.revision ?? null, explicitParts } : {}),
    }, async ctx => {
      const current = fiscalId ? await fiscalForUpdate(tx, org, fiscalId, body.revision) : null;
      if (current && current.sha256 !== upload.sha256) throw new FinanceError('A edição mantém o arquivo originalmente arquivado.', 409);
      if (current?.status === 'linked' && mode !== 'edit') throw new FinanceError('Esse documento já tem vínculo financeiro. Use a edição dos dados fiscais.', 409);
      if (mode === 'edit' && current?.status !== 'linked') throw new FinanceError('Escolha arquivar ou manter pendente.');
      const identity = catalog ? await checkFiscalIdentity(tx, org, upload, review, fiscalId) : null;
      if (onlyDocument) {
        await verifyFiscalClassifications(tx, org, options);
        await persistFiscalReview(tx, user, { current, upload, review, identity, action: mode, at: ctx.at, options,
          status: mode === 'edit' ? 'linked' : mode === 'archive' ? 'archived' : 'pending', receiptId: current?.receiptId ?? null, transactionIds: [] });
        return null;
      }
      const [prior] = replacedId ? await tx.select({ id: receipts.id, transactionId: receipts.transactionId, sha256: receipts.sha256 }).from(receipts)
        .where(attachmentScope(org, replacedId)).limit(1) : [];
      if (replacedId && (!prior || prior.transactionId !== targetId)) throw new FinanceError('Comprovante não encontrado.', 404);
      if (replacedId) await protectFiscalOriginal(tx, org, replacedId);
      const matches = await findMatches(tx, org, fields, upload.sha256, replacedId);
      if (proof && proofFields) {
        const proofMatches = await findMatches(tx, org, proofFields, proof.sha256, null);
        if (proofMatches.some(item => item.recordedPix || item.exactFile || item.reason === 'Mesmo identificador PIX')) {
          throw new FinanceDocumentDuplicate(proofMatches, 'Esse pagamento já está registrado. Vincule o documento ao lançamento correspondente.');
        }
      }
      const recordedPix = matches.find(match => match.recordedPix);
      if (recordedPix && ((mode !== 'link' && mode !== 'linkPayment') || targetId !== recordedPix.id)) {
        throw new FinanceDocumentDuplicate(matches, documentPixRecordedMessage);
      }
      const conflicts = matches.filter(match => match.id !== targetId
        || (mode === 'settle' && !['Mesmo valor e data', 'Mesmo valor, data e fornecedor ou cliente'].includes(match.reason)));
      if (catalog && (mode === 'schedule' || mode === 'postMovement' || mode === 'settle')
        && conflicts.some(match => match.exactFile || match.reason === 'Mesmo identificador PIX'
          || match.reason === 'Mesma chave de nota fiscal' && validFiscalAccessKey(fields.accessKey))) {
        throw new FinanceDocumentDuplicate(matches, 'Este documento já está associado a uma operação financeira. Confira os vínculos encontrados.');
      }
      if (conflicts.length && (!reason || conflicts.some(match => !confirmedDuplicates.includes(match.id)))) {
        throw new FinanceDocumentDuplicate(matches);
      }
      const create = mode === 'schedule' || mode === 'postMovement';
      let supplierId = options.supplierId;
      if (create && fields.direction !== 'income' && body.createSupplier === true && !supplierId) {
        if (!fields.party || fields.party.length > 100 || !fields.taxId) {
          throw new FinanceError('Informe o CPF ou CNPJ e um nome de até 100 caracteres para cadastrar o fornecedor.');
        }
        const existing = await documentSuppliers(tx, org, fields);
        if (existing.length > 1) throw new FinanceError('Há mais de um fornecedor compatível. Selecione o cadastro correto.', 409);
        supplierId = existing[0]?.id ?? await createDocumentSupplier(ctx, fields.party, fields.taxId);
      }
      const net = readCents(fields.total) ?? 0;
      const principal = net - (readCents(fields.interest) ?? 0) - (readCents(fields.penalty) ?? 0) + (readCents(fields.discount) ?? 0);
      if (mode === 'settle' && (net <= 0 || principal <= 0 || principal > maxFinanceCents)) {
        throw new FinanceError('Confira o valor líquido e os ajustes da baixa.');
      }
      const ledgerOptions = {
        ...options, id: targetId, supplierId, type: fields.direction, description: fields.description,
        amount: fields.total, issueDate: fields.issueDate, competenceDate: options.competenceDate || fields.issueDate,
        transactionDate: mode === 'schedule' ? fields.dueDate : fields.movementDate,
        paymentMethod: Object.entries(paymentMethods).find(([key, label]) => key === fields.method || label === fields.method)?.[0] ?? fields.method,
        principal: (principal / 100).toFixed(2), interest: fields.interest, penalty: fields.penalty, discount: fields.discount,
      };
      if (mode === 'linkPayment') {
        const [payment] = await tx.select({ id: ledger.id }).from(ledger).where(and(
          eq(ledger.organizationId, org), eq(ledger.id, targetId!), eq(ledger.status, 'realized'),
          inArray(ledger.type, documentTypes), sql`${ledger.source} NOT IN ('finance_reversal', 'finance_license_reversal')`,
          sql`NOT EXISTS(SELECT 1 FROM ${financeEntryDetails} WHERE ${financeEntryDetails.organizationId} = ${org} AND ${financeEntryDetails.reversesId} = ${ledger.id})`,
        )).limit(1);
        if (!payment) throw new FinanceError('Selecione um pagamento realizado e vigente desta empresa.', 409);
      }
      const transactionIds: number[] = [];
      if (explicitParts) for (const [index, part] of installments.entries()) {
        transactionIds.push(await applyDocumentLedgerAction(ctx, {
          ...ledgerOptions, amount: part.total, transactionDate: part.dueDate,
          description: `${fields.description.slice(0, 215)} · Parcela ${part.number || index + 1}`,
        }, 'schedule'));
      }
      else transactionIds.push(await applyDocumentLedgerAction(ctx, ledgerOptions, mode === 'linkPayment' ? 'link' : mode));
      const transactionId = transactionIds[0];
      const attached = await tx.select({ id: receipts.id, sha256: receipts.sha256 }).from(receipts).where(and(
        eq(receipts.organizationId, org), eq(receipts.transactionId, transactionId),
      ));
      const duplicate = attached.find(row => row.sha256 === upload.sha256 && row.id !== replacedId);
      if (duplicate) {
        if (replacedId) throw new FinanceError('Esse arquivo já está anexado ao lançamento.', 409);
        if (catalog) await persistFiscalReview(tx, user, { current, upload, review, identity, action: mode, at: ctx.at, options,
          status: 'linked', receiptId: duplicate.id, transactionIds });
        return transactionId;
      }
      if (!replacedId && attached.length + (proof ? 2 : 1) > 5) throw new FinanceError('Cada lançamento aceita até cinco comprovantes.', 409);
      const { name, mime, sha256, bytes } = upload;
      let receiptId = replacedId;
      if (replacedId) await tx.update(receipts).set({ name, mime, sha256, bytes }).where(attachmentScope(org, replacedId));
      else {
        const [created] = await tx.insert(receipts).values({ organizationId: org, transactionId, name, mime, sha256, bytes }).$returningId();
        receiptId = created.id;
      }
      const reviewed = {
        taxId: fields.taxId, documentNumber: fields.number.toUpperCase(), accessKey: fields.accessKey, pixId: fields.pixId,
        reviewedFields: JSON.stringify({ ...fields, installments }), updatedBy: user.id, updatedAt: ctx.at,
      };
      await tx.insert(details).values({
        ...reviewed, receiptId: receiptId!, organizationId: org, addedBy: user.id, addedAt: ctx.at,
      }).onDuplicateKeyUpdate({ set: reviewed });
      if (proof && proofFields) {
        const [usedProof] = await tx.select({ id: receipts.id }).from(receipts).where(and(eq(receipts.organizationId, org), eq(receipts.sha256, proof.sha256))).limit(1);
        if (usedProof) throw new FinanceError('Esse comprovante de pagamento já está vinculado. Confira o lançamento anterior.', 409);
        const [attachedProof] = await tx.insert(receipts).values({ ...proof, organizationId: org, transactionId }).$returningId();
        await tx.insert(details).values({ receiptId: attachedProof.id, organizationId: org, taxId: proofFields.taxId,
          documentNumber: '', accessKey: '', pixId: proofFields.pixId, reviewedFields: JSON.stringify(proofFields),
          addedBy: user.id, updatedBy: user.id, addedAt: ctx.at, updatedAt: ctx.at });
      }
      if (catalog) {
        await verifyFiscalClassifications(tx, org, options);
        await persistFiscalReview(tx, user, { current, upload, review, identity, action: mode, at: ctx.at, options,
          status: 'linked', receiptId, transactionIds });
      }
      return transactionId;
    }, { notify: !onlyDocument });
  });
}

async function protectFiscalOriginal(tx: FinanceTx, org: number, receiptId: number) {
  const [catalog] = await tx.select({ id: financeFiscalDocuments.id }).from(financeFiscalDocuments).where(and(
    eq(financeFiscalDocuments.organizationId, org), eq(financeFiscalDocuments.receiptId, receiptId),
  )).limit(1);
  if (catalog) throw new FinanceError('O original pertence à Central de Documentos Fiscais e deve ser preservado.', 409);
}

export async function deleteFinanceDocument(user: SessionUser, id: number, body: Body) {
  if (!mayDeleteFinanceDocument(user)) throw new FinanceError('Somente um Master pode excluir comprovantes.', 403);
  const reason = text(body.reason, 220);
  if (body.confirmed !== true || !reason) throw new FinanceError('Confirme a exclusão e informe o motivo.');
  const org = user.organizationId;
  return getDb().transaction(async tx => {
    await lockFinanceOrganization(tx, org);
    return saveFinanceOperation(tx, user, { requestId: body.requestId, action: 'document_delete', id, reason }, async () => {
      const [row] = await tx.select({ transactionId: receipts.transactionId }).from(receipts).where(attachmentScope(org, id)).limit(1);
      if (!row) throw new FinanceError('Comprovante não encontrado.', 404);
      await protectFiscalOriginal(tx, org, id);
      await tx.delete(receipts).where(attachmentScope(org, id));
      return row.transactionId;
    });
  });
}
