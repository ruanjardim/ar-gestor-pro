import { createHash } from 'node:crypto';
import { brazilianPhoneDigits, isValidBrazilianPhone } from './phone.ts';

export type CustomerDuplicateRisk = 'low' | 'moderate' | 'high';

export type CustomerDuplicateDraft = {
  name: string;
  phones: string[];
  whatsapp: string;
  excludeClientId?: number | null;
};

export type CustomerDuplicateCandidate = {
  id: number;
  name: string;
  phone: string;
  phones: string[];
  whatsapp: string;
};

export type CustomerDuplicateMatchedField =
  | 'name'
  | 'phone'
  | 'whatsapp'
  | 'phone_whatsapp';

export type CustomerDuplicateMatch = CustomerDuplicateCandidate & {
  internalCode: string;
  risk: CustomerDuplicateRisk;
  nameSimilarity: number;
  matchedFields: CustomerDuplicateMatchedField[];
  crossMatches: { phoneToWhatsapp: boolean; whatsappToPhone: boolean };
  reasons: string[];
};

export type CustomerDuplicateDetection = {
  risk: CustomerDuplicateRisk;
  matches: CustomerDuplicateMatch[];
  requiresResolution: boolean;
  fingerprint: string;
};

export type CustomerDuplicateResolution = {
  confirmedDistinct?: boolean;
  justification?: string;
  conflictIds?: number[];
  fingerprint?: string;
};

export type CustomerDuplicateReportItem = {
  current: CustomerDuplicateCandidate;
  conflict: CustomerDuplicateMatch;
};

const NAME_PARTICLES = new Set([
  'a',
  'as',
  'da',
  'das',
  'de',
  'do',
  'dos',
  'e',
]);
const HIGH_NAME_SIMILARITY = 0.84;
const LOW_NAME_SIMILARITY = 0.58;
const riskOrder: Record<CustomerDuplicateRisk, number> = {
  low: 0,
  moderate: 1,
  high: 2,
};

export function normalizeCustomerName(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function nameTokens(value: string) {
  return normalizeCustomerName(value).split(' ').filter(Boolean);
}

function coreNameTokens(value: string) {
  return nameTokens(value).filter((token) => !NAME_PARTICLES.has(token));
}

function levenshteinDistance(left: string, right: string) {
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;

  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const substitution =
        previous[rightIndex - 1] +
        (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1);
      current[rightIndex] = Math.min(
        previous[rightIndex] + 1,
        current[rightIndex - 1] + 1,
        substitution,
      );
    }
    previous = current;
  }
  return previous[right.length];
}

function stringSimilarity(left: string, right: string) {
  if (!left && !right) return 1;
  const length = Math.max(left.length, right.length);
  if (!length) return 1;
  return Math.max(0, 1 - levenshteinDistance(left, right) / length);
}

function tokenSimilarity(left: string, right: string) {
  if (left === right) return 1;
  if ((left.length === 1 || right.length === 1) && left[0] === right[0])
    return 0.94;
  if (left.length < 3 || right.length < 3) return 0;
  return stringSimilarity(left, right);
}

function alignedTokenSimilarity(left: string[], right: string[]) {
  if (!left.length || !right.length) return 0;
  const available = new Set(right.map((_, index) => index));
  let total = 0;

  for (const token of left) {
    let bestIndex = -1;
    let bestScore = 0;
    for (const index of available) {
      const score = tokenSimilarity(token, right[index]);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    if (bestIndex >= 0 && bestScore >= 0.55) {
      available.delete(bestIndex);
      total += bestScore;
    }
  }

  return total / Math.max(left.length, right.length);
}

export function customerNameSimilarity(left: string, right: string) {
  const normalizedLeft = normalizeCustomerName(left);
  const normalizedRight = normalizeCustomerName(right);
  if (!normalizedLeft || !normalizedRight) return 0;
  if (normalizedLeft === normalizedRight) return 1;

  const leftCore = coreNameTokens(left);
  const rightCore = coreNameTokens(right);
  const leftCoreText = leftCore.join(' ');
  const rightCoreText = rightCore.join(' ');
  if (leftCoreText && leftCoreText === rightCoreText) return 0.98;

  return Math.min(
    1,
    Math.max(
      stringSimilarity(normalizedLeft, normalizedRight),
      leftCoreText && rightCoreText ? stringSimilarity(leftCoreText, rightCoreText) * 0.97 : 0,
      alignedTokenSimilarity(leftCore, rightCore),
      alignedTokenSimilarity(rightCore, leftCore),
    ),
  );
}

export function normalizeCustomerContact(value: string) {
  return isValidBrazilianPhone(value) ? brazilianPhoneDigits(value) : '';
}

export function customerContactsEquivalent(left: string, right: string) {
  const normalizedLeft = normalizeCustomerContact(left);
  const normalizedRight = normalizeCustomerContact(right);
  if (!normalizedLeft || !normalizedRight) return false;
  if (normalizedLeft === normalizedRight) return true;

  const [shorter, longer] =
    normalizedLeft.length < normalizedRight.length
      ? [normalizedLeft, normalizedRight]
      : [normalizedRight, normalizedLeft];
  return (
    longer.length === 11 &&
    shorter.length === 10 &&
    longer.slice(0, 2) === shorter.slice(0, 2) &&
    longer[2] === '9' &&
    /^[6-9]/.test(shorter.slice(2)) &&
    longer.slice(3) === shorter.slice(2)
  );
}

function uniqueContacts(values: string[]) {
  const normalized = new Map<string, string>();
  for (const value of values) {
    const contact = normalizeCustomerContact(value);
    if (contact && !normalized.has(contact)) normalized.set(contact, value);
  }
  return [...normalized.values()];
}

function contactSetsMatch(left: string[], right: string[]) {
  return left.some((leftValue) =>
    right.some((rightValue) =>
      customerContactsEquivalent(leftValue, rightValue),
    ),
  );
}

function evaluateCandidate(
  draft: CustomerDuplicateDraft,
  candidate: CustomerDuplicateCandidate,
): CustomerDuplicateMatch | null {
  const nameSimilarity = customerNameSimilarity(draft.name, candidate.name);
  const normalizedDraftName = normalizeCustomerName(draft.name);
  const normalizedCandidateName = normalizeCustomerName(candidate.name);
  const nameExact =
    Boolean(normalizedDraftName) &&
    normalizedDraftName === normalizedCandidateName;
  const nameHigh = nameExact || nameSimilarity >= HIGH_NAME_SIMILARITY;
  const nameLow = nameSimilarity >= LOW_NAME_SIMILARITY;

  const draftPhones = uniqueContacts(draft.phones);
  const candidatePhones = uniqueContacts([
    candidate.phone,
    ...candidate.phones,
  ]);
  const draftWhatsapp = uniqueContacts([draft.whatsapp]);
  const candidateWhatsapp = uniqueContacts([candidate.whatsapp]);
  const phoneMatch = contactSetsMatch(draftPhones, candidatePhones);
  const whatsappMatch = contactSetsMatch(draftWhatsapp, candidateWhatsapp);
  const phoneToWhatsapp = contactSetsMatch(draftPhones, candidateWhatsapp);
  const whatsappToPhone = contactSetsMatch(draftWhatsapp, candidatePhones);
  const crossMatch = phoneToWhatsapp || whatsappToPhone;
  const contactMatch = phoneMatch || whatsappMatch || crossMatch;

  let risk: CustomerDuplicateRisk | null = null;
  if (contactMatch && nameHigh) risk = 'high';
  else if (contactMatch || nameHigh) risk = 'moderate';
  else if (nameLow) risk = 'low';
  if (!risk) return null;

  const matchedFields: CustomerDuplicateMatchedField[] = [];
  const reasons: string[] = [];
  if (nameHigh) {
    matchedFields.push('name');
    reasons.push(
      nameExact
        ? 'Nome completo idêntico'
        : `Nomes ${Math.round(nameSimilarity * 100)}% semelhantes`,
    );
  } else if (nameLow) {
    reasons.push(
      `Nomes parcialmente semelhantes (${Math.round(nameSimilarity * 100)}%)`,
    );
  }
  if (phoneMatch) {
    matchedFields.push('phone');
    reasons.push('Telefone coincidente');
  }
  if (whatsappMatch) {
    matchedFields.push('whatsapp');
    reasons.push('WhatsApp coincidente');
  }
  if (crossMatch) {
    matchedFields.push('phone_whatsapp');
    reasons.push('Coincidência cruzada entre telefone e WhatsApp');
  }

  return {
    ...candidate,
    internalCode: `#${candidate.id}`,
    risk,
    nameSimilarity,
    matchedFields: [...new Set(matchedFields)],
    crossMatches: { phoneToWhatsapp, whatsappToPhone },
    reasons: [...new Set(reasons)],
  };
}

function canonicalIdentity(name: string, phones: string[], whatsapp: string) {
  return [
    normalizeCustomerName(name),
    [...new Set(phones.map(normalizeCustomerContact).filter(Boolean))].sort(),
    normalizeCustomerContact(whatsapp),
  ];
}

function detectionFingerprint(draft: CustomerDuplicateDraft, matches: CustomerDuplicateMatch[]) {
  if (!matches.length) return '';
  const compared = [...matches].sort((left, right) => left.id - right.id).map((match) => [
    match.id,
    match.risk,
    canonicalIdentity(match.name, [match.phone, ...match.phones], match.whatsapp),
  ]);
  const reviewed = [draft.excludeClientId ?? null, canonicalIdentity(draft.name, draft.phones, draft.whatsapp), compared];
  return createHash('sha256').update(JSON.stringify(reviewed)).digest('hex');
}

export function detectCustomerDuplicates(
  draft: CustomerDuplicateDraft,
  candidates: CustomerDuplicateCandidate[],
): CustomerDuplicateDetection {
  const matches = candidates
    .filter((candidate) => candidate.id !== draft.excludeClientId)
    .map((candidate) => evaluateCandidate(draft, candidate))
    .filter((match): match is CustomerDuplicateMatch => Boolean(match))
    .sort(
      (left, right) =>
        riskOrder[right.risk] - riskOrder[left.risk] ||
        right.nameSimilarity - left.nameSimilarity ||
        left.id - right.id,
    );
  const actionable = matches.filter((match) => match.risk !== 'low');
  const risk = matches[0]?.risk ?? 'low';

  return {
    risk,
    matches,
    requiresResolution: actionable.length > 0,
    fingerprint: detectionFingerprint(draft, actionable),
  };
}

export function validateCustomerDuplicateResolution(
  detection: CustomerDuplicateDetection,
  resolution: CustomerDuplicateResolution | null | undefined,
) {
  if (!detection.requiresResolution)
    return { valid: true as const, justification: '' };
  const justification = resolution?.justification?.trim() ?? '';
  const confirmedIds = new Set(
    (resolution?.conflictIds ?? []).filter(Number.isInteger),
  );
  const requiredIds = detection.matches
    .filter((match) => match.risk !== 'low')
    .map((match) => match.id);

  if (!resolution?.confirmedDistinct) {
    return {
      valid: false as const,
      error: 'Confira os possíveis clientes duplicados antes de continuar.',
    };
  }
  if (justification.length < 10) {
    return {
      valid: false as const,
      error:
        'Explique em pelo menos 10 caracteres por que este é um cliente distinto.',
    };
  }
  if (resolution.fingerprint !== detection.fingerprint ||
      requiredIds.length !== confirmedIds.size || requiredIds.some((id) => !confirmedIds.has(id))) {
    return {
      valid: false as const,
      error:
        'A lista de conflitos mudou. Revise os clientes encontrados novamente.',
    };
  }
  return { valid: true as const, justification: justification.slice(0, 500) };
}

export function buildCustomerDuplicateReport(
  candidates: CustomerDuplicateCandidate[],
) {
  const report: CustomerDuplicateReportItem[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const current = candidates[index];
    const detection = detectCustomerDuplicates(
      {
        name: current.name,
        phones: uniqueContacts([current.phone, ...current.phones]),
        whatsapp: current.whatsapp,
        excludeClientId: current.id,
      },
      candidates.slice(index + 1),
    );
    for (const conflict of detection.matches) {
      if (conflict.risk !== 'low') report.push({ current, conflict });
    }
  }
  return report;
}
