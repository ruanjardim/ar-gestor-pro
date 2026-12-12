import { and, desc, eq, getTableColumns, like } from 'drizzle-orm';
import { clientWhatsappSelection, ensureSubscriptionBillingSchema, getDb, withClientBillingLock, type Database } from '@/db';
import { clients, messageLogs, settings, whatsappConnections } from '@/db/schema';
import { saoPauloDateKey } from '@/lib/business-date';
import { chargeAllowed, cycleCharge } from '@/lib/subscription-billing';
import { SubscriptionError } from '@/lib/subscription-planning';
import { loadClientBilling } from '@/lib/subscription-service';
import { normalizeCollectionPhone } from '@/lib/whatsapp-collection-rules';

type MessageKind = 'due' | 'late' | 'renew' | 'test';

const defaultMessages = {
  due: 'Olá {nome}, lembramos que sua cobrança vence em {vencimento}, no valor de {valor}.\n\nPIX: {pix_chave}\nRecebedor: {pix_recebedor}\nBanco: {pix_banco}\nConta: {pix_conta}',
  late: 'Olá {nome}, sua cobrança venceu em {vencimento}, no valor de {valor}.\n\nPIX: {pix_chave}\nRecebedor: {pix_recebedor}\nBanco: {pix_banco}\nConta: {pix_conta}',
  renew: 'Olá {nome}, sua renovação foi registrada. Novo vencimento: {vencimento}. Valor: {valor}.\n\nPIX: {pix_chave}\nRecebedor: {pix_recebedor}',
};

const money = (value: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
const dateBr = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
export const normalizePhone = (value: string) => {
  const digits = normalizeCollectionPhone(value);
  if (!digits) throw new SubscriptionError('Telefone inválido. Informe DDD e número do WhatsApp.', 400);
  return digits;
};

export async function getOrganizationSettings(organizationId: number, db: Pick<Database, 'select'> = getDb()) {
  const rows = await db.select().from(settings).where(like(settings.key, `${organizationId}:%`));
  return Object.fromEntries(rows.map((row) => [row.key.slice(row.key.indexOf(':') + 1), row.value]));
}

export function renderBillingMessage(
  kind: Exclude<MessageKind, 'test'>,
  client: { name: string; dueDate: string; amount: number },
  organizationName: string,
  values: Record<string, string>,
) {
  const key = kind === 'due' ? 'dueMessage' : kind === 'late' ? 'lateMessage' : 'renewMessage';
  const replacements: Record<string, string> = {
    nome: client.name,
    nome_cliente: client.name,
    valor: money(client.amount),
    vencimento: dateBr(client.dueDate),
    data_vencimento: dateBr(client.dueDate),
    empresa: organizationName,
    pix_chave: values.pixKey || 'não informado',
    pix_tipo: values.pixType || '',
    pix_recebedor: values.pixName || 'não informado',
    pix_banco: values.pixBank || '',
    pix_conta: values.pixAccount || '',
  };
  let message = values[key] || defaultMessages[kind];
  if (values.includePix === 'false') message = message.split('\n').filter((line) => !/\{pix_(chave|tipo|recebedor|banco|conta)\}/.test(line)).join('\n');
  for (const [name, replacement] of Object.entries(replacements)) message = message.replaceAll(`{${name}}`, replacement);
  return message.split('\n').filter((line) => !/^\s*(PIX|Recebedor|Banco|Conta):\s*$/.test(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function insertLog(values: typeof messageLogs.$inferInsert, db: Pick<Database, 'insert'> = getDb()) {
  await db.insert(messageLogs).values(values);
}

export async function prepareClientBillingMessage(organizationId: number, organizationName: string, clientId: number) {
  if (!await ensureSubscriptionBillingSchema()) throw new SubscriptionError('Não foi possível verificar a assinatura antes do envio.', 503);
  const whatsapp = await clientWhatsappSelection();
  return withClientBillingLock(organizationId, clientId, async db => {
    const [client] = await db.select({ ...getTableColumns(clients), whatsapp }).from(clients)
      .where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).limit(1);
    if (!client) throw new SubscriptionError('Cliente não encontrado.', 404);
    const today = saoPauloDateKey();
    const { settings: subscription, periods } = await loadClientBilling(db, organizationId, clientId, today);
    const amount = cycleCharge(client.amount, subscription);
    if (!chargeAllowed(client, periods, today) || !(amount > 0)) throw new SubscriptionError('A assinatura não tem cobrança elegível.', 409);
    const phone = normalizePhone(client.whatsapp || client.phone);
    const values = await getOrganizationSettings(organizationId, db);
    const message = renderBillingMessage(client.dueDate < today ? 'late' : 'due', { ...client, amount }, organizationName, values);
    return { phone, message };
  });
}

export async function confirmAssistedBillingMessage(organizationId: number, clientId: number, confirmationId: string, phone: string, message: string) {
  const whatsapp = await clientWhatsappSelection();
  return withClientBillingLock(organizationId, clientId, async db => {
    const [client] = await db.select({ dueDate: clients.dueDate, phone: clients.phone, whatsapp }).from(clients)
      .where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).limit(1);
    if (!client) throw new SubscriptionError('Cliente não encontrado.', 404);
    const providerMessageId = `manual:${confirmationId}`;
    const [existing] = await db.select({ id: messageLogs.id }).from(messageLogs).where(and(
      eq(messageLogs.organizationId, organizationId), eq(messageLogs.clientId, clientId), eq(messageLogs.providerMessageId, providerMessageId),
    )).limit(1);
    if (existing) return false;
    if (normalizePhone(client.whatsapp || client.phone) !== phone) {
      throw new SubscriptionError('O telefone do cliente mudou. Abra a cobrança novamente.', 409);
    }
    await insertLog({ organizationId, clientId, recipient: phone, messagePreview: message.slice(0, 500),
      kind: client.dueDate < saoPauloDateKey() ? 'late' : 'due', status: 'manual_confirmed', providerMessageId,
      createdAt: new Date().toISOString() }, db);
    return true;
  });
}

export async function getWhatsappSummary(organizationId: number) {
  const db = getDb();
  const [connections, logs] = await Promise.all([
    db.select({ provider: whatsappConnections.provider, displayPhone: whatsappConnections.displayPhone,
      status: whatsappConnections.status, verifiedName: whatsappConnections.verifiedName, lastCheckedAt: whatsappConnections.lastCheckedAt })
      .from(whatsappConnections).where(eq(whatsappConnections.organizationId, organizationId)).limit(1),
    db.select().from(messageLogs).where(eq(messageLogs.organizationId, organizationId)).orderBy(desc(messageLogs.createdAt)).limit(60),
  ]);
  return { connection: connections[0] ?? null, logs };
}
