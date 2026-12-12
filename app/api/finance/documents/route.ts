import { ensureFinanceDocumentSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema } from '@/db';
import { authErrorResponse, ensureSameOrigin, requireFinanceAccess } from '@/lib/auth';
import { FinanceError } from '@/lib/finance-actions';
import { maxDocumentBytes } from '@/lib/finance-document-fields';
import { verifyDocumentFile } from '@/lib/finance-document-file';
import { deleteFinanceDocument, documentId, FinanceDocumentDuplicate, inspectFinanceDocument, readStoredFinanceDocument, storeFinanceDocument } from '@/lib/finance-documents';
import { dispatchOperationalNotifications } from '@/lib/operational-push-after';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const maxFieldsBytes = 24 * 1024;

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
    const id = documentId(new URL(request.url).searchParams.get('receipt'))!;
    return json(await readStoredFinanceDocument(user, id));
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
    const raw = await boundedBody(request, maxDocumentBytes + maxFieldsBytes);
    const form = await new Response(raw, { headers: { 'Content-Type': contentType } }).formData();
    const fields = form.get('review');
    const file = form.get('document');
    if (typeof fields !== 'string' || fields.length > maxFieldsBytes || !(file instanceof File)) {
      throw new FinanceError('Selecione um comprovante e revise os dados.');
    }
    const review = objectFrom(fields);
    if (review.confirmed !== true) throw new FinanceError('Confirme a inclusão do comprovante.');
    const result = await storeFinanceDocument(user, review, await verifyDocumentFile(file));
    if (!result.replayed) dispatchOperationalNotifications(user.organizationId);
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
