import { and, asc, eq } from 'drizzle-orm';

import { clientWhatsappSelection, getDb, type Database } from '@/db';
import { clientDuplicateDecisions, clientPhones, clients } from '@/db/schema';
import { writeAudit, type SessionUser } from '@/lib/auth';
import {
  buildCustomerDuplicateReport,
  detectCustomerDuplicates,
  type CustomerDuplicateCandidate,
  type CustomerDuplicateDetection,
  type CustomerDuplicateDraft,
} from '@/lib/customer-duplicate-detection';

export type CustomerDuplicateDecision =
  | 'blocked'
  | 'confirmed_distinct'
  | 'use_existing'
  | 'view_existing'
  | 'complement_information'
  | 'cancelled';

export class CustomerDuplicateDetectionService {
  constructor(
    private readonly organizationId: number,
    private readonly db: Pick<Database, 'select' | 'insert' | 'execute'> = getDb(),
  ) {}

  private async listCandidates() {
    const whatsapp = await clientWhatsappSelection();
    const rows = await this.db
      .select({
        id: clients.id,
        name: clients.name,
        phone: clients.phone,
        whatsapp,
        additionalPhone: clientPhones.phone,
      })
      .from(clients)
      .leftJoin(clientPhones, and(
        eq(clientPhones.clientId, clients.id),
        eq(clientPhones.organizationId, clients.organizationId),
      ))
      .where(eq(clients.organizationId, this.organizationId))
      .orderBy(asc(clients.id), asc(clientPhones.sortOrder), asc(clientPhones.id));

    const candidates = new Map<number, CustomerDuplicateCandidate>();
    for (const { additionalPhone, ...row } of rows) {
      const candidate = candidates.get(row.id) ?? { ...row, phones: [] };
      if (additionalPhone) candidate.phones.push(additionalPhone);
      candidates.set(row.id, candidate);
    }
    return [...candidates.values()];
  }

  async detect(draft: CustomerDuplicateDraft) {
    return detectCustomerDuplicates(draft, await this.listCandidates());
  }

  async report() {
    return buildCustomerDuplicateReport(await this.listCandidates());
  }

  async recordDecision(user: SessionUser, input: {
    clientId?: number | null;
    decision: CustomerDuplicateDecision;
    detection: CustomerDuplicateDetection;
    justification?: string;
  }) {
    const conflicts = input.detection.matches.filter((match) => match.risk !== 'low');
    const conflictIds = conflicts.map((match) => match.id);
    await this.db.insert(clientDuplicateDecisions).values({
      organizationId: this.organizationId,
      userId: user.id,
      clientId: input.clientId ?? null,
      decision: input.decision,
      risk: input.detection.risk,
      conflictClientIds: JSON.stringify(conflictIds),
      reasons: JSON.stringify(conflicts.map((match) => ({
        clientId: match.id,
        risk: match.risk,
        matchedFields: match.matchedFields,
        reasons: match.reasons,
      }))),
      justification: input.justification ?? '',
      createdAt: new Date().toISOString(),
    });
    const details = [`Risco ${input.detection.risk} · #${conflictIds.join(', #')}`, input.justification]
      .filter(Boolean)
      .join(' · ');
    await writeAudit(user, `customer_duplicate_${input.decision}`, 'client', input.clientId, details, this.db);
  }
}
