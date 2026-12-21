import { ensureFinanceDocumentSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema } from '@/db';
import { authErrorResponse, ensureSameOrigin, requireFinanceAccess } from '@/lib/auth';
import { FinanceError } from '@/lib/finance-actions';
import { maxDocumentBytes } from '@/lib/finance-document-fields';
import { verifyDocumentFile } from '@/lib/finance-document-file';
import { deleteFinanceDocument, documentId, FinanceDocumentDuplicate, inspectFinanceDocument, readStoredFinanceDocument, storeFinanceDocument } from '@/lib/finance-documents';
import { dispatchOperationalNotifications } from '@/lib/operational-push-after';
import { getFiscalDocument, getFiscalOriginal, getFiscalRevision, listFiscalDocuments } from '@/lib/finance-fiscal-catalog';
import { fiscalItemLabels, type FiscalItem } from '@/lib/finance-fiscal-fields';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const maxFieldsBytes = 512 * 1024;
const maxProofBytes = 2 * 1024 * 1024;

async function financeDocumentUser(request: Request) {
  if (request.method !== 'GET') ensureSameOrigin(request, request.method === 'PUT' ? 'multipart/form-data' : 'application/json');
  const user = await requireFinanceAccess(request);
  const readiness = await Promise.all([ensureFinancialPlanningSchema(), ensureSubscriptionBillingSchema(), ensureFinanceDocumentSchema()]);
  if (!readiness.every(Boolean)) throw new FinanceError('A digitalização financeira está indisponível. Tente novamente.', 503);
  return user;
}

function failure(error: unknown) {
  const auth = authErrorResponse(error);
  if (auth) return auth;
  if (error instanceof FinanceDocumentDuplicate) return json({ error: error.message, matches: error.matches }, 409);
  if (error instanceof FinanceError) return json({ error: error.message }, error.status);
  if (error instanceof SyntaxError || error instanceof TypeError) return json({ error: 'Não foi possível ler os dados enviados.' }, 400);
  const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : error;
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : '';
  if (code === 'ER_DUP_ENTRY') return json({ error: 'Já existe um registro com os mesmos dados nesta empresa.' }, 409);
  console.error('[finance documents] Falha da operação.', code);
  return json({ error: 'Não foi possível concluir a operação com o comprovante.' }, 500);
}

function objectFrom(raw: string) {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FinanceError('Dados do comprovante inválidos.');
  return value as Record<string, unknown>;
}

async function boundedBody(request: Request, max: number) {
  if (Number(request.headers.get('content-length')) > max) throw new FinanceError('Arquivo ou formulário acima do limite permitido.', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new FinanceError('Envie os dados do comprovante.');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        void reader.cancel().catch(() => undefined);
        throw new FinanceError('Arquivo ou formulário acima do limite permitido.', 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, total);
}

export async function GET(request: Request) {
  try {
    const user = await financeDocumentUser(request);
    const params = new URL(request.url).searchParams;
    if (params.has('receipt')) return json(await readStoredFinanceDocument(user, documentId(params.get('receipt'))!));
    if (params.has('fiscal')) {
      const id = documentId(params.get('fiscal'))!;
      if (params.has('original')) {
        const original = await getFiscalOriginal(user, id);
        const inline = params.get('original') === 'inline' && original.mime !== 'application/xml';
        return new Response(new Uint8Array(original.bytes), { headers: {
          ...headers, 'Content-Type': original.mime, 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(original.name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16))}`,
          'Content-Security-Policy': "sandbox; default-src 'none'",
        } });
      }
      if (params.has('revision')) return json(await getFiscalRevision(user, id, documentId(params.get('revision'))!));
      return json(await getFiscalDocument(user, id));
    }
    if (params.has('export')) {
      const items = params.get('export') === 'items';
      params.set('export', '1');
      params.delete('legacy');
      const result = await listFiscalDocuments(user, params);
      const columns = ['Documento', 'Tipo', 'Emissão', 'Fornecedor ou beneficiário', 'CPF/CNPJ', 'Chave de acesso', 'Valor', 'Situação'];
      const itemFields = Object.keys(fiscalItemLabels) as (keyof FiscalItem)[];
      const safeCsv = (value: unknown) => {
        const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
        return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
      };
      const rows = result.rows.flatMap(row => {
        if (!('id' in row)) return [];
        const data = [row.number, row.kind, row.issueDate, row.party, row.taxId, row.accessKey, row.amountCents == null ? '' : (Number(row.amountCents) / 100).toFixed(2).replace('.', ','), row.status];
        if (!items) return [data];
        const products: FiscalItem[] = typeof row.items === 'string' ? JSON.parse(row.items) : [];
        return products.map(product => [...data, ...itemFields.map(field => product[field])]);
      });
      const csv = [items ? [...columns, ...Object.values(fiscalItemLabels)] : columns, ...rows].map(row => row.map(safeCsv).join(';')).join('\r\n');
      return new Response('\uFEFF' + csv, { headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${items ? 'itens-fiscais' : 'documentos-fiscais'}.csv"`,
        ...(result.next ? { 'X-Next-Document': String(result.next) } : {}),
      } });
    }
    return json(await listFiscalDocuments(user, params));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    const user = await financeDocumentUser(request);
    const body = objectFrom((await boundedBody(request, maxFieldsBytes)).toString('utf8'));
    return json(await inspectFinanceDocument(user, body));
  } catch (error) { return failure(error); }
}

export async function PUT(request: Request) {
  try {
    const user = await financeDocumentUser(request);
    const contentType = request.headers.get('content-type') ?? '';
    const raw = await boundedBody(request, maxDocumentBytes + maxFieldsBytes + maxProofBytes + 16_384);
    const form = await new Response(raw, { headers: { 'Content-Type': contentType } }).formData();
    const fields = form.get('review');
    const file = form.get('document');
    const proof = form.get('proof');
    if (typeof fields !== 'string' || Buffer.byteLength(fields) > maxFieldsBytes || !(file instanceof File)) {
      throw new FinanceError('Selecione um comprovante e revise os dados.');
    }
    const review = objectFrom(fields);
    if (review.confirmed !== true) throw new FinanceError('Confirme a inclusão do comprovante.');
    if (proof != null && (!(proof instanceof File) || proof.size > maxProofBytes)) {
      throw new FinanceError('O comprovante separado precisa ter até 2 MB.', 413);
    }
    const result = await storeFinanceDocument(user, review, await verifyDocumentFile(file),
      proof instanceof File ? await verifyDocumentFile(proof) : undefined);
    if (!result.replayed && !['archive', 'pending', 'edit'].includes(String(review.mode))) dispatchOperationalNotifications(user.organizationId);
    return json(result);
  } catch (error) { return failure(error); }
}

export async function DELETE(request: Request) {
  try {
    const user = await financeDocumentUser(request);
    const id = documentId(new URL(request.url).searchParams.get('receipt'))!;
    const body = objectFrom((await boundedBody(request, maxFieldsBytes)).toString('utf8'));
    const result = await deleteFinanceDocument(user, id, body);
    if (!result.replayed) dispatchOperationalNotifications(user.organizationId);
    return json(result);
  } catch (error) { return failure(error); }
}
