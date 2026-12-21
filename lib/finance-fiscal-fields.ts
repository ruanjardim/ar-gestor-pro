export const fiscalIdentityLabels = {
  series: 'Série', protocol: 'Protocolo de autorização', authorizedAt: 'Data e hora da autorização',
  movementAt: 'Data e hora de entrada ou saída', operationNature: 'Natureza da operação',
  operationType: 'Tipo de operação',
} as const;

export const fiscalPartyLabels = {
  name: 'Razão social ou nome', tradeName: 'Nome fantasia', taxId: 'CPF ou CNPJ',
  stateRegistration: 'Inscrição estadual', address: 'Endereço', city: 'Município', state: 'UF', postalCode: 'CEP',
} as const;

export const fiscalTotalLabels = {
  products: 'Produtos', services: 'Serviços', freight: 'Frete', insurance: 'Seguro',
  discount: 'Descontos', other: 'Outras despesas', icmsBase: 'Base do ICMS', icms: 'ICMS',
  icmsStBase: 'Base do ICMS-ST', icmsSt: 'ICMS-ST', ipi: 'IPI', pis: 'PIS', cofins: 'COFINS', iss: 'ISS',
} as const;

export const fiscalItemLabels = {
  code: 'Código', description: 'Produto ou serviço', ncm: 'NCM', cfop: 'CFOP', cst: 'CST / CSOSN',
  unit: 'Unidade', quantity: 'Quantidade', unitPrice: 'Valor unitário', discount: 'Desconto',
  total: 'Valor total', icmsBase: 'Base do ICMS', icms: 'ICMS', icmsRate: 'Alíquota ICMS',
  icmsStBase: 'Base do ICMS-ST', icmsSt: 'ICMS-ST', icmsStRate: 'Alíquota ICMS-ST',
  ipi: 'IPI', ipiRate: 'Alíquota IPI', pis: 'PIS', pisRate: 'Alíquota PIS', cofins: 'COFINS', cofinsRate: 'Alíquota COFINS',
  iss: 'ISS', issRate: 'Alíquota ISS', notes: 'Dados adicionais',
} as const;

type FieldValues<Labels> = Partial<Record<keyof Labels, string>>;
export type FiscalItem = FieldValues<typeof fiscalItemLabels>;
export type FiscalDocument = {
  identity: FieldValues<typeof fiscalIdentityLabels>;
  issuer: FieldValues<typeof fiscalPartyLabels>;
  recipient: FieldValues<typeof fiscalPartyLabels>;
  totals: FieldValues<typeof fiscalTotalLabels>;
  items: FiscalItem[];
};
export type ReadingConfidence = Record<string, number>;
export const maxFiscalItems = 200;

export function emptyFiscalDocument(): FiscalDocument {
  return { identity: {}, issuer: {}, recipient: {}, totals: {}, items: [] };
}

export function validFiscalAccessKey(key: string) {
  if (!/^\d{44}$/.test(key) || !['55', '65'].includes(key.slice(20, 22))) return false;
  const month = Number(key.slice(4, 6));
  if (month < 1 || month > 12) return false;
  let sum = 0;
  for (let index = 0; index < 43; index++) sum += Number(key[42 - index]) * (2 + index % 8);
  const digit = 11 - sum % 11;
  return Number(key[43]) === (digit >= 10 ? 0 : digit);
}

export function validFiscalTaxId(id: string) {
  if (!/^(?:\d{11}|[A-Z0-9]{12}\d{2})$/.test(id) || /^(.)\1+$/.test(id)) return false;
  const corporate = id.length === 14;
  const prefix = id.slice(0, -2);
  const check = (value: string) => {
    let sum = 0;
    for (let index = 0; index < value.length; index++) sum += (value.charCodeAt(value.length - 1 - index) - 48)
      * (corporate ? 2 + index % 8 : 2 + index);
    const remainder = sum % 11;
    return remainder < 2 ? '0' : String(11 - remainder);
  };
  const first = check(prefix);
  return id.endsWith(first + check(prefix + first));
}

export function fiscalDecimal(value: string, precision = 2) {
  return new RegExp('^\\d{1,12}(?:[.,]\\d{1,' + precision + '})?$').test(value) ? value.replace('.', ',') : '';
}

export function recognizedConfidence(
  fields: Record<string, unknown>, fiscal: FiscalDocument | undefined, score: number,
): ReadingConfidence {
  const confidence: ReadingConfidence = {};
  const mark = (path: string, value: unknown) => {
    if (typeof value === 'string' && value) confidence[path] = score;
  };
  for (const [key, value] of Object.entries(fields)) mark(key, value);
  if (fiscal) {
    for (const group of ['identity', 'issuer', 'recipient', 'totals'] as const) {
      for (const [key, value] of Object.entries(fiscal[group])) mark(group + '.' + key, value);
    }
    fiscal.items.forEach((item, index) => {
      for (const [key, value] of Object.entries(item)) mark('items.' + index + '.' + key, value);
    });
  }
  return confidence;
}
