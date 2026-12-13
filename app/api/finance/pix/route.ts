import { authErrorResponse, ensureSameOrigin, requireFinanceAccess } from '@/lib/auth';
import { isDateKey } from '@/lib/business-date';
import { EfiPixError, efiPixConfig, requireEfiPixConfig } from '@/lib/efi-pix-bank';
import { reconcileStatementFee } from '@/lib/efi-pix-ledger';
import { efiFormId, readEfiBody } from '@/lib/efi-pix-request';
import { efiEndToEndId, efiMoneyCents, efiObject } from '@/lib/efi-pix-rules';
import { createEfiCharge, reconcileEfiReceipt, registerEfiWebhook, requirePixSchema, testEfiConnection, updateEfiCharge } from '@/lib/efi-pix-service';
import { pixDetail, pixSummary, projectPixCharge } from '@/lib/efi-pix-view';
import { dispatchOperationalNotifications } from '@/lib/operational-push-after';
import { subscriptionErrorResponse } from '@/lib/subscription-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

function failure(error: unknown) {
  if (error instanceof EfiPixError) {
    const status = error.status >= 400 && error.status <= 599 ? error.status : 502;
    return json({ error: error.message, stage: error.stage }, status);
  }
  if (error instanceof SyntaxError) return json({ error: 'Dados da operação inválidos.' }, 400);
  return authErrorResponse(error) ?? subscriptionErrorResponse(error) ?? json({ error: 'A operação Pix não foi concluída.' }, 500);
}

export async function GET(request: Request) {
  try {
    const user = await requireFinanceAccess(request);
    const config = efiPixConfig(user.organizationId);
    if (!config) return json({ enabled: false });
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('charge');
    if (id) return json(await pixDetail(config, efiFormId(id)));
    const page = efiFormId(searchParams.get('page') ?? 1);
    const client = searchParams.get('client');
    return json(await pixSummary(config, page, searchParams.get('view') ?? '', client ? efiFormId(client) : undefined));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireFinanceAccess(request);
    const config = requireEfiPixConfig(user.organizationId);
    const body = efiObject(JSON.parse((await readEfiBody(request, 8_192)).toString('utf8')));
    if (body.action === 'diagnose') return json(await testEfiConnection(config));
    if (body.action === 'registerWebhook') {
      if (user.role !== 'master' || body.confirmed !== true) throw new EfiPixError('A confirmação do webhook requer um perfil Master.', 403);
      return json(await registerEfiWebhook(config));
    }
    if (body.action === 'create') {
      const dueDate = typeof body.dueDate === 'string' ? body.dueDate : '';
      if (!isDateKey(dueDate)) throw new EfiPixError('Confirme o vencimento da mensalidade.');
      const charge = await createEfiCharge(config, user, efiFormId(body.clientId), dueDate);
      dispatchOperationalNotifications(user.organizationId);
      return json(projectPixCharge(charge));
    }
    if (body.action === 'refresh' || body.action === 'cancel') {
      if (body.action === 'cancel' && body.confirmed !== true) throw new EfiPixError('Confirme o cancelamento da cobrança.');
      const charge = await updateEfiCharge(config, user, efiFormId(body.id), body.action === 'cancel');
      dispatchOperationalNotifications(user.organizationId);
      return json(projectPixCharge(charge));
    }
    if (body.action === 'reconcile') {
      if (!efiEndToEndId(body.reference)) throw new EfiPixError('Informe o identificador EndToEnd do Pix.');
      const decision = body.receiptId !== undefined ? { receiptId: efiFormId(body.receiptId) }
        : body.bookWithoutRenewal === true ? { bookWithoutRenewal: true as const } : undefined;
      if (decision && body.confirmed !== true) throw new EfiPixError('Confirme a conciliação financeira.');
      const result = await reconcileEfiReceipt(config, user, efiFormId(body.id), body.reference, decision);
      dispatchOperationalNotifications(user.organizationId);
      return json(result);
    }
    if (body.action === 'fee') {
      const fee = efiMoneyCents(body.amount);
      if (fee === null || typeof body.date !== 'string' || typeof body.reference !== 'string' || body.confirmed !== true) {
        throw new EfiPixError('Confirme os dados da tarifa no extrato Efí.');
      }
      await requirePixSchema();
      await reconcileStatementFee(config.organizationId, config.environment, user.id, efiFormId(body.id), fee, body.date, body.reference);
      dispatchOperationalNotifications(user.organizationId);
      return json({ ok: true });
    }
    throw new EfiPixError('Operação Pix indisponível.');
  } catch (error) { return failure(error); }
}
