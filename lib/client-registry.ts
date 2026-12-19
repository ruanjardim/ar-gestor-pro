import { brazilianPhoneDigits, formatBrazilianPhone } from './phone.ts';

export type ClientRegistryRecord = {
  id: number;
  name: string;
  phone: string;
  phones?: ReadonlyArray<{ phone: string }>;
  whatsapp?: string | null;
  taxId?: string | null;
  cpfCnpj?: string | null;
  email?: string | null;
  dueDate: string;
};

const compactTaxId = (value: string) => value.replace(/[^0-9A-Z]/gi, '').toUpperCase();

export function clientRegistryTaxId(client: ClientRegistryRecord) {
  return (client.taxId ?? client.cpfCnpj ?? '').trim();
}

export function formatClientTaxId(value: string) {
  const normalized = compactTaxId(value);
  if (/^\d{11}$/.test(normalized)) {
    return normalized.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  }
  if (/^[0-9A-Z]{12}\d{2}$/.test(normalized)) {
    return normalized.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5');
  }
  return value.trim();
}

export function clientRegistryPrimaryPhone(client: ClientRegistryRecord) {
  return client.phones?.[0]?.phone?.trim() || client.phone.trim();
}

export function formatClientRegistryDueDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return '';
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return '';
  return `${day}/${month}/${year}`;
}

export function clientRegistrySearchText(client: ClientRegistryRecord) {
  const taxId = clientRegistryTaxId(client);
  const phones = [client.phone, client.whatsapp ?? '', ...(client.phones ?? []).map(item => item.phone)].filter(Boolean);
  const phoneTokens = phones.flatMap(phone => [phone, formatBrazilianPhone(phone), brazilianPhoneDigits(phone)]);
  return [
    String(client.id),
    `#${client.id}`,
    client.name,
    taxId,
    formatClientTaxId(taxId),
    compactTaxId(taxId),
    client.email ?? '',
    ...phoneTokens,
  ].join(' ');
}
