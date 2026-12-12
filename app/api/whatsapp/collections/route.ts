import { after } from 'next/server';
import { AuthError, authErrorResponse, ensureSameOrigin, requireUser } from '@/lib/auth';
import { subscriptionErrorResponse, validSubscriptionId } from '@/lib/subscription-service';
import {
  changeCollectionContact, checkCollectionConnection, collectionClientSummary, collectionSummary, requireCollectionSchema, saveCollectionRules,
} from '@/lib/whatsapp-collection-state';
import { parseCollectionRules } from '@/lib/whatsapp-collection-rules';
import { WhatsAppCollectionError } from '@/lib/whatsapp-cloud';
import { queueManualCollection, runWhatsAppCollectionsJob } from '@/lib/whatsapp-collections';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

async function authorizedUser(request: Request) {
  const user = await requireUser(request);
  if (user.role !== 'master' && !user.financeAccess && !user.platformAdmin) throw new AuthError(403, 'Seu perfil não tem acesso à Central de Cobranças.');
  return user;
}

function failure(error: unknown) {
  if (error instanceof WhatsAppCollectionError) return json({ error: error.message }, error.status);
  return authErrorResponse(error) ?? subscriptionErrorResponse(error) ?? json({ error: 'Não foi possível acessar a Central de Cobranças.' }, 500);
}

export async function GET(request: Request) {
  try {
    const user = await authorizedUser(request);
    const { searchParams } = new URL(request.url);
    const requested = searchParams.get('page') || '1';
    const page = /^[1-9]\d{0,6}$/.test(requested) ? Number(requested) : 1;
    if (searchParams.has('clientId')) return json(await collectionClientSummary(user.organizationId, validSubscriptionId(searchParams.get('clientId')), page));
    return json(await collectionSummary(user.organizationId, page, searchParams.get('state') ?? ''));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await authorizedUser(request);
    if (Number(request.headers.get('content-length')) > 8192) return json({ error: 'Solicitação muito grande.' }, 413);
    const body: Record<string, unknown> | null = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Solicitação inválida.' }, 400);
    await requireCollectionSchema();
    switch (body.action) {
      case 'saveRules': {
        if (user.role !== 'master') throw new AuthError(403, 'Somente um Master pode alterar a automação.');
        const rules = parseCollectionRules(body.rules);
        if (!rules || typeof body.enabled !== 'boolean') return json({ error: 'Configure um horário válido para cada regra.' }, 400);
        await saveCollectionRules(user, rules, body.enabled);
        return json({ ok: true });
      }
      case 'verify':
        if (user.role !== 'master') throw new AuthError(403, 'Somente um Master pode verificar a conta da Meta.');
        await checkCollectionConnection(user);
        return json({ ok: true });
      case 'grant':
      case 'revoke':
      case 'automatic': {
        const id = validSubscriptionId(body.clientId);
        const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
        const evidence = typeof body.evidence === 'string' ? body.evidence.trim() : '';
        if (evidence.length > 300 || phone.length > 40 || body.action !== 'revoke' && typeof body.automatic !== 'boolean') {
          return json({ error: 'Confira o número, a preferência e o registro da autorização.' }, 400);
        }
        await changeCollectionContact(user, id, body.action, phone, evidence, body.automatic === true);
        return json({ ok: true });
      }
      case 'sendReminder': {
        const queued = await queueManualCollection(user, validSubscriptionId(body.clientId));
        after(async () => {
          try { await runWhatsAppCollectionsJob(); }
          catch { console.warn('[whatsapp] O lembrete ficou na fila para o próximo agendamento.'); }
        });
        return json(queued, 202);
      }
      default:
        return json({ error: 'Ação desconhecida.' }, 400);
    }
  } catch (error) { return failure(error); }
}
