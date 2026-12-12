import { and, eq } from 'drizzle-orm';
import { ensureAppLicenseSchema, ensureClientDevicesSchema, ensureEnterpriseFinanceSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema, getDb } from '@/db';
import { financeReceipts } from '@/db/schema';
import { authErrorResponse, ensureSameOrigin, requireFinanceAccess } from '@/lib/auth';
import { FinanceError, runFinanceAction } from '@/lib/finance-actions';
import { financeSnapshot } from '@/lib/finance-ledger';
import { readCurrentAppLicenses } from '@/lib/app-license-service';
import { dispatchPaymentNotification } from '@/lib/operational-push-after';

export const dynamic = 'force-dynamic';
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });

async function requireFinance(request: Request) {
  const user = await requireFinanceAccess(request);
  const readiness = await Promise.all([
    ensureFinancialPlanningSchema(), ensureSubscriptionBillingSchema(), ensureEnterpriseFinanceSchema(),
  ]);
  if (!readiness.every(Boolean)) throw new FinanceError('A gestão financeira está indisponível. Tente novamente.', 503);
  return user;
}

function failure(error: unknown) {
  const auth = authErrorResponse(error);
  if (auth) return auth;
  if (error instanceof FinanceError) return json({ error: error.message }, error.status);
  if (error instanceof SyntaxError) return json({ error: 'Dados inválidos.' }, 400);
  const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
  console.error('[finance] A operação falhou.', code);
  return json({ error: 'Não foi possível concluir a operação financeira.' }, 500);
}

export async function GET(request: Request) {
  try {
    const user = await requireFinance(request);
    const requested = new URL(request.url).searchParams.get('receipt');
    if (requested === null) {
      const snapshot = await financeSnapshot(user);
      if (await ensureAppLicenseSchema() && await ensureClientDevicesSchema()) {
        const licenses = await readCurrentAppLicenses(user.organizationId).catch(() => null);
        if (licenses) snapshot.appLicenseCounts = {
          paid: licenses.filter(row => row.status === 'paid').length,
          exempt: licenses.filter(row => row.status === 'exempt').length,
        };
      }
      return json(snapshot);
    }
    const id = Number(requested);
    if (!/^\d+$/.test(requested) || !Number.isInteger(id) || id < 1 || id > 2_147_483_647) {
      return json({ error: 'Comprovante inválido.' }, 400);
    }
    const [receipt] = await getDb().select().from(financeReceipts).where(and(
      eq(financeReceipts.organizationId, user.organizationId), eq(financeReceipts.id, id),
    )).limit(1);
    if (!receipt) return json({ error: 'Comprovante não encontrado.' }, 404);
    const safeFilename = receipt.name.replace(/[^a-zA-Z0-9_.-]/g, '_');
    return new Response(new Uint8Array(receipt.bytes), { headers: {
      ...privateHeaders, 'Content-Type': receipt.mime,
      'Content-Disposition': 'attachment; filename="' + safeFilename + '"',
    } });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireFinance(request);
    const maxBody = 2_010_000;
    if (Number(request.headers.get('content-length')) > maxBody) return json({ error: 'Arquivo acima do limite permitido.' }, 413);
    const raw = await request.text();
    if (raw.length > maxBody) return json({ error: 'Arquivo acima do limite permitido.' }, 413);
    const body = JSON.parse(raw) as Record<string, unknown> | null;
    if (!body || Array.isArray(body) || typeof body !== 'object') return json({ error: 'Dados inválidos.' }, 400);
    const result = await runFinanceAction(user, body);
    if (!result.replayed && (body.action === 'postMovement' || body.action === 'settle')) dispatchPaymentNotification(user.organizationId);
    return json(result);
  } catch (error) { return failure(error); }
}
