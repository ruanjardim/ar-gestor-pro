import { ensureCustomerDuplicateSchema, getDb } from '@/db';
import { authErrorResponse, ensureSameOrigin, requireUser } from '@/lib/auth';
import type { CustomerDuplicateDraft } from '@/lib/customer-duplicate-detection';
import { CustomerDuplicateDetectionService } from '@/lib/customer-duplicate-detection-service';

export const dynamic = 'force-dynamic';

const decisions = ['use_existing', 'view_existing', 'complement_information', 'cancelled'] as const;

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function asRecord(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function draftFromBody(raw: Record<string, unknown>): CustomerDuplicateDraft {
  const id = raw.excludeClientId;
  return {
    name: typeof raw.name === 'string' ? raw.name.slice(0, 191) : '',
    phones: Array.isArray(raw.phones)
      ? raw.phones.slice(0, 5).filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 40))
      : [],
    whatsapp: typeof raw.whatsapp === 'string' ? raw.whatsapp.slice(0, 40) : '',
    excludeClientId: typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null,
  };
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const conflicts = await new CustomerDuplicateDetectionService(user.organizationId).report();
    return json({ generatedAt: new Date().toISOString(), count: conflicts.length, conflicts });
  } catch (error) {
    return authErrorResponse(error) ?? json({ error: 'Falha ao gerar o relatório de possíveis duplicidades.' }, 500);
  }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireUser(request);
    const body = asRecord(await request.json().catch(() => null));
    const rawDraft = asRecord(body?.draft);
    if (!body || !rawDraft) return json({ error: 'Informe os dados do cadastro a verificar.' }, 400);
    const draft = draftFromBody(rawDraft);

    if (body.mode === 'detect') {
      return json(await new CustomerDuplicateDetectionService(user.organizationId).detect(draft));
    }
    const decision = decisions.find((option) => option === body.decision);
    if (body.mode !== 'decision' || !decision) {
      return json({ error: 'Operação de duplicidade inválida.' }, 400);
    }
    if (!await ensureCustomerDuplicateSchema()) {
      return json({ error: 'Temporariamente indisponível para registrar a decisão. Tente novamente.' }, 503);
    }

    return await getDb().transaction(async (tx) => {
      const service = new CustomerDuplicateDetectionService(user.organizationId, tx);
      const detection = await service.detect(draft);
      const match = detection.matches.find((candidate) => candidate.id === body.targetClientId && candidate.risk !== 'low');
      if (!match) {
        return json({ error: 'O cliente selecionado não faz mais parte dos conflitos encontrados.' }, 409);
      }
      await service.recordDecision(user, { clientId: match.id, decision, detection });
      return json({ ok: true });
    });
  } catch (error) {
    return authErrorResponse(error) ?? json({ error: 'Falha na verificação de duplicidades. Tente novamente.' }, 500);
  }
}
