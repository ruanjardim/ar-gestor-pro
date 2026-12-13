import { SaxesParser } from 'saxes';

export const documentMimeTypes = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
  'application/xml': 'xml',
} as const;

export type DocumentMime = keyof typeof documentMimeTypes;
export const maxDocumentBytes = 6 * 1024 * 1024;
export const documentKinds = {
  invoice: 'Nota fiscal',
  coupon: 'Cupom fiscal',
  receipt: 'Recibo',
  pix: 'Comprovante PIX',
  transfer: 'Transferência',
  boleto: 'Boleto bancário',
  bill: 'Fatura',
  proof: 'Comprovante de pagamento',
  other: 'Outro documento',
} as const;

export const documentModes = {
  schedule: 'Agendar conta',
  postMovement: 'Registrar valor já pago ou recebido',
  settle: 'Baixar conta existente',
  link: 'Somente anexar a um lançamento',
} as const;

export type DocumentMode = keyof typeof documentModes;

export function isDocumentCashOperation(mode: DocumentMode | '') {
  return mode === 'postMovement' || mode === 'settle';
}

export function needsDocumentPaymentProof(kind: DocumentFields['kind'], fiscalXml = false) {
  return fiscalXml || kind === 'invoice' || kind === 'coupon' || kind === 'boleto' || kind === 'bill';
}

export const documentPaymentProofMessage = 'Use um comprovante de pagamento ou recebimento para registrar a movimentação. Este documento pode ser agendado ou anexado.';
export const documentPixRecordedMessage = 'Este Pix já foi registrado no Financeiro. Vincule o comprovante ao lançamento existente.';

export type DocumentFields = {
  kind: keyof typeof documentKinds | '';
  direction: 'income' | 'expense' | 'cost' | 'investment' | '';
  party: string;
  taxId: string;
  issueDate: string;
  movementDate: string;
  dueDate: string;
  total: string;
  discount: string;
  interest: string;
  penalty: string;
  description: string;
  number: string;
  accessKey: string;
  method: string;
  pixId: string;
};

export const emptyDocumentFields: DocumentFields = {
  kind: '', direction: '', party: '', taxId: '', issueDate: '', movementDate: '', dueDate: '',
  total: '', discount: '', interest: '', penalty: '', description: '', number: '', accessKey: '', method: '', pixId: '',
};

export type DocumentMatch = {
  id: number;
  description: string;
  date: string;
  amount: number;
  status: string;
  reason: string;
  exactFile: boolean;
  recordedPix?: boolean;
};

export type DocumentInspection = {
  matches: DocumentMatch[];
  suggestions: {
    supplierId: number | null;
    categoryId: number | null;
    costCenterId: number | null;
    accountId: number | null;
  };
};

export type StoredFinanceDocument = {
  id: number;
  transactionId: number;
  name: string;
  mime: string;
  fields: DocumentFields | null;
  addedAt: string | null;
  addedBy: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  canDelete: boolean;
};

export function validDocumentDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '9999-12-31') return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function documentTaxId(value: string): string {
  const clean = value.toUpperCase().replace(/[./\-\s]/g, '');
  return /^(?:\d{11}|[A-Z0-9]{12}\d{2})$/.test(clean) ? clean : '';
}

function sameValue(values: string[]) {
  const distinct = [...new Set(values.filter(Boolean))];
  return distinct.length === 1 ? distinct[0] : '';
}

function dateFromText(value: string) {
  const br = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(value);
  const date = br ? [br[3], br[2].padStart(2, '0'), br[1].padStart(2, '0')].join('-')
    : (/\b\d{4}-\d{2}-\d{2}(?=T|\b)/.exec(value)?.[0] ?? '');
  return validDocumentDate(date) ? date : '';
}

function moneyFromText(value: string) {
  const amounts = [...value.matchAll(/(?:^|[^\d.,/-])(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?![\d.,/-])/g)];
  return sameValue(amounts.map(match => match[1].replace(/\./g, '')));
}

function normalized(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function interpretDocumentText(text: string): DocumentFields {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const head = normalized(lines.slice(0, 12).join(' '));
  const proofHeading = lines.slice(0, 4).map(normalized).find(line =>
    /^(?:comprovante (?:de |do )?(?:pix|pagamento|recebimento|transferencia|ted|doc)|pix comprovante|recibo)\b/.test(line));
  const kind = /\b(?:danfe|nota fiscal)\b/.test(head) ? (/\b(cupom|consumidor|nfc-e)\b/.test(head) ? 'coupon' : 'invoice')
    : /\bcupom fiscal\b/.test(head) ? 'coupon'
      : !proofHeading && /\bboleto\b|\blinha digitavel\b/.test(head) ? 'boleto'
        : !proofHeading && /\bfatura\b/.test(head) ? 'bill'
          : /\bcomprovante\b.*\bpix\b|\bpix\b.*\bcomp(?:rovante)?\b/.test(head) ? 'pix'
            : /\bcomprovante\b.*\b(?:transferencia|ted|doc)\b/.test(head) ? 'transfer'
              : /\brecibo\b/.test(head) ? 'receipt'
                : proofHeading || /\bcomprovante\b.*\bpagamento\b/.test(head) ? 'proof' : '';
  function find(label: RegExp, parse: (value: string) => string, nextLine = true) {
    const matches = lines.flatMap((line, index) => {
      const key = label.exec(normalized(line));
      if (!key) return [];
      const value = line.slice(key[0].length).replace(/^[\s:–-]+/, '');
      return [parse(value || (nextLine ? lines[index + 1] ?? '' : ''))];
    });
    return sameValue(matches);
  }
  const taxValues = lines.flatMap(line => [...line.matchAll(/\b(?:[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})\b/gi)].map(m => documentTaxId(m[0])));
  const party = find(/^(?:nome do (?:fornecedor|beneficiario|favorecido|emitente)|fornecedor|beneficiario|favorecido|emitente|recebedor)\b/, value => {
    const name = value.split(/(?:\s{2,}|\b(?:CPF|CNPJ)\b)/i)[0].trim();
    return /[A-Za-zÀ-ÿ]{2}/.test(name) && !/\b(?:data|valor|conta|ag[eê]ncia|banco|razão social)\b/i.test(name) ? name.slice(0, 150) : '';
  });
  const method = kind === 'pix' ? 'PIX'
    : find(/^(?:forma|meio) de pagamento\b/, value => /\b(?:pix|dinheiro|boleto|ted|cart[aã]o|transfer[eê]ncia|d[eé]bito|cr[eé]dito|cheque)\b/i.test(value) ? value.slice(0, 45) : '');
  return {
    kind, direction: '', party, method,
    taxId: sameValue([...taxValues, find(/^(?:cpf|cnpj)\b/, value => documentTaxId(value), false)]),
    issueDate: find(/^(?:(?:data (?:da |de ))?emissao|emitid[oa] em)\b/, dateFromText),
    movementDate: find(/^(?:data (?:d[oa] )?(?:pagamento|movimentacao|transferencia|transacao|recebimento)|pag(?:o|amento) em|recebido em)\b/, dateFromText),
    dueDate: find(/^(?:(?:data (?:d[eo] )?)?vencimento|vence em)\b/, dateFromText),
    total: find(/^(?:valor (?:total|pago|recebido|a pagar|da (?:nota|transacao|transferencia|fatura|operacao|compra|cobranca)|do (?:documento|boleto|pagamento|pix))|total a pagar|total geral|total(?=\s*(?::|r\$|\d|$)))\b/, moneyFromText)
      || (['pix', 'transfer', 'proof'].includes(kind) ? find(/^valor(?=\s*(?::|r\$|\d|$))/, moneyFromText) : ''),
    discount: find(/^(?:valor (?:d[eo] )?)?descontos?\b/, moneyFromText),
    interest: find(/^(?:valor (?:d[eo] )?)?juros\b(?!\s*(?:e|\/)\s*multa)/, moneyFromText),
    penalty: find(/^(?:valor (?:d[ea] )?)?multas?\b/, moneyFromText),
    description: find(/^(?:descricao(?: (?:d[ao] (?:operacao|pagamento|transacao)))?|historico|referente a)\b/, value => value.slice(0, 240)),
    number: find(/^(?:numero (?:d[oa] (?:documento|nota|fatura|recibo)|fiscal)|n[º°o] (?:d[oa] (?:documento|nota|recibo)|nf)|nf-e n[º°o]?)\s*/, value => /^[A-Z0-9][A-Z0-9./-]{0,39}(?=\s|$)/i.exec(value)?.[0] ?? ''),
    accessKey: find(/^chave de acesso\b(?:\s+(?:da nota fiscal|da nf-e))?/, value => {
      const digits = value.replace(/\s/g, '');
      return /^\d{44}$/.test(digits) ? digits : '';
    }),
    pixId: find(/^(?:end\s*to\s*end(?:\s*id)?|e2e(?:id)?|id (?:d[ao] )?(?:transacao(?: pix)?|pix)|identificador (?:d[ao] )?(?:transacao(?: pix)?|pix))\b/, value =>
      /^[ED][A-Za-z0-9]{31}$/i.test(value) || (kind === 'pix' && /^[A-Za-z0-9-]{18,64}$/.test(value)) ? value : ''),
  };
}

export function parseNFeXml(xml: string): DocumentFields {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('O XML contém uma declaração externa não permitida.');
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  const values = new Map<string, string[]>();
  let current = '';
  let key = '';
  let invoices = 0;
  let issue = false;
  const nfeNamespace = 'http://www.portalfiscal.inf.br/nfe';
  parser.on('error', () => { throw new Error('O arquivo XML está incompleto ou inválido.'); });
  parser.on('opentag', tag => {
    if (stack.length >= 80) throw new Error('O XML possui estrutura excessivamente profunda.');
    stack.push(tag.uri === nfeNamespace ? tag.local : '');
    current = '';
    if (tag.local !== 'infNFe' || tag.uri !== nfeNamespace) return;
    if (!['NFe/infNFe', 'nfeProc/NFe/infNFe'].includes(stack.join('/'))) return;
    invoices += 1;
    issue = true;
    key = /^NFe(\d{44})$/.exec(tag.attributes.Id?.value ?? '')?.[1] ?? '';
  });
  parser.on('text', value => { if (issue && current.length < 1024) current += value.slice(0, 1024 - current.length); });
  parser.on('cdata', value => { if (issue && current.length < 1024) current += value.slice(0, 1024 - current.length); });
  const expected = /^(?:ide\/(?:nNF|mod|natOp|dhEmi|dEmi)|emit\/(?:xNome|CPF|CNPJ)|total\/ICMSTot\/(?:vNF|vDesc)|cobr\/dup\/dVenc|pag\/detPag\/tPag)$/;
  parser.on('closetag', () => {
    if (issue) {
      const path = stack.slice(stack.indexOf('infNFe') + 1).join('/');
      if (expected.test(path) && current.trim()) {
        const stored = values.get(path) ?? [];
        if (stored.length < 2 || stored[0] === current.trim()) {
          if (!stored.includes(current.trim())) stored.push(current.trim());
          values.set(path, stored);
        }
      }
      if (stack.at(-1) === 'infNFe') issue = false;
    }
    stack.pop();
    current = '';
  });
  parser.write(xml).close();
  if (invoices !== 1) throw new Error('Importe o XML de uma única NF-e ou NFC-e.');
  const read = (path: string) => sameValue(values.get(path) ?? []);
  const decimal = (path: string) => /^\d{1,11}\.\d{2}$/.test(read(path)) ? read(path).replace('.', ',') : '';
  const methods: Record<string, string> = {
    '01': 'Dinheiro', '02': 'Cheque', '03': 'Cartão de crédito', '04': 'Cartão de débito',
    '15': 'Boleto', '16': 'Depósito bancário', '17': 'PIX', '18': 'Transferência', '20': 'PIX',
  };
  return {
    ...emptyDocumentFields,
    kind: read('ide/mod') === '65' ? 'coupon' : 'invoice',
    party: read('emit/xNome').slice(0, 150),
    taxId: documentTaxId(sameValue([read('emit/CPF'), read('emit/CNPJ')])),
    issueDate: dateFromText(read('ide/dhEmi') || read('ide/dEmi')),
    dueDate: dateFromText(read('cobr/dup/dVenc')),
    total: decimal('total/ICMSTot/vNF'),
    discount: decimal('total/ICMSTot/vDesc'),
    description: read('ide/natOp').slice(0, 240),
    number: read('ide/nNF').slice(0, 40),
    accessKey: key,
    method: methods[read('pag/detPag/tPag')] ?? '',
  };
}
