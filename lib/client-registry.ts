import { brazilianPhoneDigits, formatBrazilianPhone } from './phone.ts';

export type ClientRegistryRecord = {
  id: number;
  registryCode: number | null;
  name: string;
  phone: string;
  phones?: ReadonlyArray<{ phone: string }>;
  whatsapp?: string | null;
  email?: string | null;
  dueDate: string;
};

export const clientRegistryOrders = [
  { key: 'id-asc', label: 'ID (crescente)' },
  { key: 'id-desc', label: 'ID (decrescente)' },
  { key: 'name-asc', label: 'Nome (A–Z)' },
  { key: 'name-desc', label: 'Nome (Z–A)' },
  { key: 'phone-asc', label: 'Telefone (crescente)' },
  { key: 'phone-desc', label: 'Telefone (decrescente)' },
] as const;

type RegistryOrder = (typeof clientRegistryOrders)[number]['key'];
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

export function clientRegistryPrimaryPhone(client: ClientRegistryRecord) {
  return client.phones?.[0]?.phone.trim() || client.phone.trim();
}

export function formatClientRegistryDueDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return '';
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return '';
  return `${day}/${month}/${year}`;
}

export function clientRegistrySearchText(client: ClientRegistryRecord, details = '') {
  const phones = new Set([client.phone, client.whatsapp ?? '', ...(client.phones ?? []).map(item => item.phone)].filter(Boolean));
  const contacts = [...phones].flatMap(phone => [phone, formatBrazilianPhone(phone), brazilianPhoneDigits(phone)]);
  return normalize([client.registryCode ?? '', client.name, ...contacts, details].join(' '));
}

export function clientRegistryQuery(value: string) {
  const text = normalize(value);
  const exactId = /^#\s*(\d+)$/.exec(text);
  const phone = /^[\d()+. -]+$/.test(text) ? brazilianPhoneDigits(text) : '';
  return { text, id: exactId ? Number(exactId[1]) : null, phone };
}

export function matchesClientRegistryQuery(
  client: ClientRegistryRecord,
  index: string,
  query: ReturnType<typeof clientRegistryQuery>,
) {
  return query.id !== null ? client.registryCode === query.id
    : index.includes(query.text) || Boolean(query.phone && index.includes(query.phone));
}

function compareId(left: ClientRegistryRecord, right: ClientRegistryRecord, descending = false) {
  if (left.registryCode == null || right.registryCode == null) {
    if (left.registryCode == null && right.registryCode == null) return left.id - right.id;
    return left.registryCode == null ? 1 : -1;
  }
  return (left.registryCode - right.registryCode) * (descending ? -1 : 1);
}

export function compareClientRegistry(left: ClientRegistryRecord, right: ClientRegistryRecord, order: RegistryOrder) {
  if (order === 'id-asc' || order === 'id-desc') return compareId(left, right, order === 'id-desc');
  if (order === 'name-asc' || order === 'name-desc') {
    return collator.compare(left.name, right.name) * (order === 'name-desc' ? -1 : 1) || compareId(left, right);
  }
  const leftPhone = brazilianPhoneDigits(clientRegistryPrimaryPhone(left));
  const rightPhone = brazilianPhoneDigits(clientRegistryPrimaryPhone(right));
  if (!leftPhone || !rightPhone) {
    return Number(!leftPhone) - Number(!rightPhone) || compareId(left, right);
  }
  return leftPhone.localeCompare(rightPhone) * (order === 'phone-desc' ? -1 : 1) || compareId(left, right);
}
