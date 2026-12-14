import { SaxesParser } from 'saxes';
import { findBoletoCodes } from './finance-document-boleto.ts';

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
  digitableLine: string;
  barcode: string;
};

export type DocumentInstallment = { number: string; dueDate: string; total: string };
export type RecognizedDocumentFields = DocumentFields & { installments: DocumentInstallment[] };

export const emptyDocumentFields: DocumentFields = {
  kind: '', direction: '', party: '', taxId: '', issueDate: '', movementDate: '', dueDate: '',
  total: '', discount: '', interest: '', penalty: '', description: '', number: '', accessKey: '', method: '', pixId: '',
  digitableLine: '', barcode: '',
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
  installments?: DocumentInstallment[];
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

const taxIdPattern = /\b(?:[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2}|\d{14}|\d{11})\b/gi;
const issuerLabel = /^(?:(?:nome|razao social|identificacao) (?:do|da) )?(?:emitente|fornecedor|beneficiario|favorecido|recebedor|cedente|prestador)\b/;
const issuerTaxLabel = /^(?:cpf|cnpj)(?:\s*\/\s*(?:cnpj|cpf))? (?:do|da) (?:beneficiario|emitente|cedente|prestador|fornecedor)\b/;
const recipientLabel = /^(?:dados d[oe] )?(?:destinatario|pagador|sacado|remetente\/destinatario|tomador|comprador)\b/;
const cnpjLabel = /^(?:cpf\s*\/\s*cnpj|cnpj\s*\/\s*cpf|cpf|cnpj)\b/;

function roleParty(value: string) {
  const name = value.replace(/\s+(?:cp[fF]|cnpj|N[º°])\b.*$/i, '').trim();
  if (/^[\d\W]*$/.test(name) || !/[\p{L}]{2}/u.test(name) || taxIds(name).length
    || /^(?:data|valor|conta|ag[eê]ncia|banco|cpf|cnpj|identifica[cç][aã]o|raz[aã]o social)\b/i.test(name)) return '';
  return name.slice(0, 150);
}

function taxIds(value: string) {
  return [...value.matchAll(taxIdPattern)].map(match => documentTaxId(match[0])).filter(Boolean);
}

function textInstallments(rows: string[][]) {
  const section = rows.findIndex(cells => cells.some(cell => /^(?:dados da fatura|fatura|duplicatas|parcelas)\b/.test(normalized(cell))));
  if (section === -1) return [];
  const installments: DocumentInstallment[] = [];
  const candidates = rows.slice(section, section + 15);
  for (const cells of candidates) {
    if (cells.some(cell => /^(?:icms|c[aá]lculo do imposto|natureza da opera[cç][aã]o|dados dos produtos|transportador)\b/i.test(cell))) break;
    const row = cells.join(' ');
    for (const match of row.matchAll(/(?<![\d./-])(?:n[°ºo.]?\s*[:-]?\s*)?([A-Z0-9-]{1,15})\s+(?:venc(?:imento)?\.?\s*[:-]?\s*)?(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}-\d{2}-\d{2})\s+(?:valor\s*[:-]?\s*)?(?:R\$\s*)?(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?![\d.,])/gi)) {
      const dueDate = dateFromText(match[2]);
      if (dueDate) installments.push({ number: match[1], dueDate, total: moneyFromText(match[3]) });
    }
  }
  return installments.filter((part, index) => installments.findIndex(item => item.number === part.number
    && item.dueDate === part.dueDate && item.total === part.total) === index).slice(0, 60);
}

export function interpretDocumentText(text: string, opticalCodes: string[] = []): RecognizedDocumentFields {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const rows = lines.map(line => line.split(/ {3,}|\t+/).map(cell => cell.trim()).filter(Boolean));
  const head = normalized(lines.slice(0, 16).join(' '));
  const proofHeading = lines.slice(0, 4).map(normalized).find(line =>
    /^(?:comprovante (?:de |do )?(?:pix|pagamento|recebimento|transferencia|ted|doc)|pix comprovante|recibo)\b/.test(line));
  const fiscal = /\b(?:danfe|nota fiscal|cupom fiscal)\b/.test(head);
  const boletoCodes = fiscal || proofHeading ? [] : findBoletoCodes(text, opticalCodes);
  const boleto = boletoCodes.length === 1 ? boletoCodes[0] : undefined;
  const kind = /\b(?:danfe|nota fiscal)\b/.test(head) ? (/\b(cupom|consumidor|nfc-e)\b/.test(head) ? 'coupon' : 'invoice')
    : /\bcupom fiscal\b/.test(head) ? 'coupon'
      : !proofHeading && (boletoCodes.length || /\bboleto\b|\blinha digitavel\b/.test(head)) ? 'boleto'
        : !proofHeading && /\bfatura\b/.test(head) ? 'bill'
          : /\bcomprovante\b.*\bpix\b|\bpix\b.*\bcomp(?:rovante)?\b/.test(head) ? 'pix'
            : /\bcomprovante\b.*\b(?:transferencia|ted|doc)\b/.test(head) ? 'transfer'
              : /\brecibo\b/.test(head) ? 'receipt'
                : proofHeading || /\bcomprovante\b.*\bpagamento\b/.test(head) ? 'proof' : '';
  function find(label: RegExp, parse: (value: string) => string, nextLine = true) {
    const valueCells = new Set<string>();
    const matches = rows.flatMap((cells, index) => cells.map((cell, column) => {
      if (valueCells.has(index + ':' + column)) return '';
      const key = label.exec(normalized(cell));
      if (!key) return '';
      const value = cell.slice(key[0].length).replace(/^[\s:–-]+/, '');
      if (value || !nextLine) return parse(value);
      const following = parse(rows[index + 1]?.[column] ?? '');
      if (following) valueCells.add((index + 1) + ':' + column);
      return following;
    }));
    return sameValue(matches);
  }
  const taxValues = lines.flatMap(line => taxIds(line.replace(/\d{15,}/g, '')));
  const issuerTax = [];
  for (const [index, cells] of rows.entries()) {
    for (const cell of cells) {
      const label = normalized(cell);
      if (issuerLabel.test(label) || issuerTaxLabel.test(label)) {
        issuerTax.push(...taxIds(cell));
        if (cells.length > 1 && cells.some(piece => cnpjLabel.test(normalized(piece)))) {
          for (const [column, piece] of cells.entries()) if (cnpjLabel.test(normalized(piece))) {
            issuerTax.push(...taxIds(piece), ...taxIds(rows[index + 1]?.[column] ?? ''));
          }
        } else {
          for (const line of lines.slice(index + 1, index + 4)) {
            const nextLabel = normalized(line);
            if (recipientLabel.test(nextLabel) || issuerLabel.test(nextLabel)) break;
            if (cnpjLabel.test(nextLabel)) issuerTax.push(...taxIds(line));
          }
        }
      }
    }
  }
  const party = find(issuerLabel, roleParty);
  const method = kind === 'pix' ? 'PIX'
    : kind === 'boleto' ? 'Boleto' : find(/^(?:forma|meio) de pagamento\b/, value => /\b(?:pix|dinheiro|boleto|ted|cart[aã]o|transfer[eê]ncia|d[eé]bito|cr[eé]dito|cheque)\b/i.test(value) ? value.slice(0, 45) : '');
  const issueDate = find(/^(?:(?:data (?:da |de |do ))?emissao|emitid[oa] em|data (?:d[oe] )?(?:documento|emiss[ãa]o))\b/, dateFromText);
  const installments = fiscal ? textInstallments(rows) : [];
  const printedDue = find(/^(?:(?:data (?:d[eo] )?)?vencimento|vence em)\b/, dateFromText);
  const eligibleDates = issueDate ? boleto?.dueDates.filter(date => date >= issueDate) ?? [] : [];
  const conflictingDue = printedDue && boleto?.dueDates.length && !boleto.dueDates.includes(printedDue);
  const dueDate = installments.length > 1 || conflictingDue ? '' : installments[0]?.dueDate || printedDue || (eligibleDates.length === 1 ? eligibleDates[0] : '');
  const printedTotal = (fiscal ? find(/^(?:valor (?:total )?da nota|valor total d[oa] (?:nf-e|documento))\b/, moneyFromText) : '')
    || find(/^(?:valor (?:total|pago|recebido|a pagar|da (?:nota|transacao|transferencia|fatura|operacao|compra|cobranca)|do (?:documento|boleto|pagamento|pix))|total a pagar|total geral|total(?=\s*(?::|r\$|\d|$)))\b/, moneyFromText)
    || (['pix', 'transfer', 'proof'].includes(kind) ? find(/^valor(?=\s*(?::|r\$|\d|$))/, moneyFromText) : '');
  const total = boleto?.total && printedTotal && boleto.total !== printedTotal ? '' : printedTotal || boleto?.total || '';
  return {
    kind, direction: '', party, method, installments,
    taxId: issuerTax.length ? sameValue(issuerTax) : sameValue(taxValues),
    issueDate,
    movementDate: find(/^(?:data (?:d[oa] )?(?:pagamento|movimentacao|transferencia|transacao|recebimento)|pag(?:o|amento) em|recebido em)\b/, dateFromText),
    dueDate, total,
    barcode: boleto?.barcode ?? '', digitableLine: boleto?.digitableLine ?? '',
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

export function parseNFeXml(xml: string): RecognizedDocumentFields {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('O XML contém uma declaração externa não permitida.');
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  const values = new Map<string, string[]>();
  const installments: DocumentInstallment[] = [];
  let installment: DocumentInstallment | undefined;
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
    if (issue && stack.slice(-3).join('/') === 'infNFe/cobr/dup') {
      if (installments.length >= 60) throw new Error('O XML contém mais de 60 parcelas.');
      installment = { number: '', dueDate: '', total: '' };
    }
    if (tag.local !== 'infNFe' || tag.uri !== nfeNamespace) return;
    if (!['NFe/infNFe', 'nfeProc/NFe/infNFe'].includes(stack.join('/'))) return;
    invoices += 1;
    issue = true;
    key = /^NFe(\d{44})$/.exec(tag.attributes.Id?.value ?? '')?.[1] ?? '';
  });
  parser.on('text', value => { if (issue && current.length < 1024) current += value.slice(0, 1024 - current.length); });
  parser.on('cdata', value => { if (issue && current.length < 1024) current += value.slice(0, 1024 - current.length); });
  const expected = /^(?:ide\/(?:nNF|mod|natOp|dhEmi|dEmi)|emit\/(?:xNome|CPF|CNPJ)|total\/ICMSTot\/(?:vNF|vDesc)|pag\/detPag\/tPag)$/;
  parser.on('closetag', () => {
    if (issue) {
      const path = stack.slice(stack.indexOf('infNFe') + 1).join('/');
      const value = current.trim();
      if (installment) {
        if (path === 'cobr/dup/nDup') installment.number = value.slice(0, 40);
        if (path === 'cobr/dup/dVenc') installment.dueDate = dateFromText(value);
        if (path === 'cobr/dup/vDup' && /^\d{1,11}\.\d{2}$/.test(value)) installment.total = value.replace('.', ',');
        if (path === 'cobr/dup') {
          installments.push(installment);
          installment = undefined;
        }
      }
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
    installments,
    kind: read('ide/mod') === '65' ? 'coupon' : 'invoice',
    party: read('emit/xNome').slice(0, 150),
    taxId: documentTaxId(sameValue([read('emit/CPF'), read('emit/CNPJ')])),
    issueDate: dateFromText(read('ide/dhEmi') || read('ide/dEmi')),
    dueDate: installments.length === 1 ? installments[0].dueDate : '',
    total: decimal('total/ICMSTot/vNF'),
    discount: decimal('total/ICMSTot/vDesc'),
    description: read('ide/natOp').slice(0, 240),
    number: read('ide/nNF').slice(0, 40),
    accessKey: key,
    method: methods[read('pag/detPag/tPag')] ?? '',
  };
}
