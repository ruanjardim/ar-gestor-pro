import type { RecognizedDocumentFields } from './finance-document-fields.ts';

export function isFiscalColumnHeading(value: string) {
  const label = value.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  return /^(?:COD(?:IGO)?(?: DO)? PROD(?:UTO)?S?|DESCR(?:ICAO)?(?: DO)? PROD(?:UTO)?S?(?: SERVICO)?|DESCRICAO|NCM|CFOP|CST|CSOSN|QUANTIDADE|VALOR UNITARIO|VALOR TOTAL)$/.test(label);
}

export function mergeFiscalReadings(first: RecognizedDocumentFields, second: RecognizedDocumentFields) {
  if (!first.fiscal || !second.fiscal) return { fields: first, needsReview: false };
  const confidence = { ...first.confidence };
  let needsReview = false;
  const mergeGroup = <T extends object>(primary: T, secondary: T, prefix = ''): T => {
    const result = { ...primary };
    const values = result as Record<string, unknown>;
    for (const [key, value] of Object.entries(secondary)) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const path = prefix + key;
      const previous = values[key];
      const evidence = second.confidence?.[path];
      if (typeof previous !== 'string' || !previous.trim()) {
        values[key] = value;
        if (evidence == null) delete confidence[path];
        else confidence[path] = evidence;
      } else if (previous === value) {
        if (evidence != null) confidence[path] = Math.max(confidence[path] ?? 0, evidence);
      } else {
        confidence[path] = Math.min(confidence[path] ?? 49, evidence ?? 49, 49);
        needsReview = true;
      }
    }
    return result;
  };
  const fields = mergeGroup(first, second);
  const a = first.fiscal.items, b = second.fiscal.items;
  const aligned = a.length > 0 && b.length > 0 && a.slice(0, Math.min(a.length, b.length))
    .every((item, index) => Boolean(item.code) && item.code === b[index].code);
  const items = aligned ? a.map((item, index) => b[index] ? mergeGroup(item, b[index], 'items.' + index + '.') : item) : [...a];
  if (!a.length || (aligned && b.length > a.length)) {
    for (let index = a.length; index < b.length; index++) {
      items.push(b[index]);
      for (const [key, value] of Object.entries(second.confidence ?? {})) {
        if (key.startsWith('items.' + index + '.')) confidence[key] = value;
      }
    }
  } else if (a.length && b.length && !aligned) {
    needsReview = true;
  }
  const installments = first.installments.length ? first.installments : second.installments;
  if (first.installments.length && second.installments.length &&
    JSON.stringify(first.installments) !== JSON.stringify(second.installments)) needsReview = true;
  if (installments.length > 1) {
    fields.dueDate = '';
    delete confidence.dueDate;
  }
  return {
    fields: { ...fields, installments, confidence, fiscal: {
      identity: mergeGroup(first.fiscal.identity, second.fiscal.identity, 'identity.'),
      issuer: mergeGroup(first.fiscal.issuer, second.fiscal.issuer, 'issuer.'),
      recipient: mergeGroup(first.fiscal.recipient, second.fiscal.recipient, 'recipient.'),
      totals: mergeGroup(first.fiscal.totals, second.fiscal.totals, 'totals.'),
      items,
    } },
    needsReview,
  };
}
