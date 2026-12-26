import { dateFromText, documentTaxId, moneyFromText, type RecognizedDocumentFields } from './finance-document-fields.ts';
import { emptyFiscalDocument, fiscalDecimal, validFiscalAccessKey, validFiscalTaxId, type FiscalItem, type ReadingConfidence } from './finance-fiscal-fields.ts';

import { isFiscalColumnHeading } from './finance-document-recovery.ts';

export type OcrWord = { text: string; x: number; y: number; w: number; h: number; confidence: number };
const clean = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
const joined = (words: OcrWord[]) => words.map(word => word.text).join(' ');
const avg = (words: OcrWord[]) => words.length ? Math.round(words.reduce((sum, word) => sum + word.confidence, 0) / words.length) : 0;
const foremost = (line: OcrWord[], limit: number) => line.filter(word => word.x + word.w / 2 < limit);
const money = (word: OcrWord) => moneyFromText(word.text);

export function spatialRows(words: OcrWord[]) {
  const rows: { y: number; h: number; words: OcrWord[] }[] = [];
  for (const word of [...words].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2))) {
    const mid = word.y + word.h / 2;
    const row = rows.at(-1);
    if (row && Math.abs(row.y - mid) <= Math.max(3, Math.min(row.h, word.h) * 0.68)) row.words.push(word);
    else rows.push({ y: mid, h: word.h, words: [word] });
  }
  return rows.map(row => ({ ...row, words: row.words.sort((a, b) => a.x - b.x) }));
}

export function fiscalKeyFromCodes(codes: string[]) {
  for (const raw of codes) {
    const candidates = raw.match(/(?<!\d)\d{44}(?!\d)/g) ?? [];
    const key = candidates.find(validFiscalAccessKey);
    if (key) return key;
  }
  return '';
}

export function readThermalItems(text: string): FiscalItem[] {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const items: FiscalItem[] = [];
  let pending: { code: string; description: string } | null = null;
  let columnHeader = false;
  for (const line of lines) {
    const label = clean(line);
    if (/^(?:QTD\.? TOTAL DE ITENS|VALOR TOTAL|VALOR A PAGAR|FORMA DE PAGAMENTO|INFORMACAO DOS TRIBUTOS)/.test(label)) break;
    if (/\bCOD(?:IGO)?\b.*\bDESCRICAO\b.*\bQT(?:D|DE)\b.*\bUNIT\b.*\bTOTAL\b/.test(label)) {
      columnHeader = true;
      continue;
    }
    const compact = columnHeader && /^(\d[\w.-]{0,24})\s+(.+?)\s+(\d+(?:[,.]\d+)?)\s+([\p{L}]{1,7})\s+(\d+[,.]\d{2,10})\s+(\d+[,.]\d{2})$/u.exec(line);
    if (compact) {
      const [, code, description, quantity, unit, unitPrice, total] = compact;
      items.push({ code, description: description.slice(0, 300), unit, quantity: fiscalDecimal(quantity, 10),
        unitPrice: fiscalDecimal(unitPrice, 10), total: fiscalDecimal(total) });
      pending = null;
      if (items.length >= 100) break;
      continue;
    }
    const amounts = /\b(?:QTD|QTDE|QUANTIDADE)\.?\s*:?\s*(\d+(?:[,.]\d+)?)\s+(?:UN(?:IDADE)?\.?\s*:?\s*([\p{L}]{1,7})\s+)?(?:V[L1I]|VLR|VALOR)\.?\s*UNIT(?:ARIO)?\.?\s*:?\s*(?:R\$\s*)?(\d+[,.]\d{2,10})\s+(?:V[L1I]|VLR|VALOR)\.?\s*TOTAL\s*:?\s*(?:R\$\s*)?(\d+[,.]\d{2})\b/iu.exec(label);
    const prelude = amounts ? line.slice(0, amounts.index).trim() : line;
    const header = /^(?:COD(?:IGO)?\.?\s*:?\s*)?([A-Z0-9][A-Z0-9.-]{0,24})\s+(.{3,})$/i.exec(prelude);
    if (header && /\d/.test(header[1]) && /\p{L}{2}/u.test(header[2]) && !/^\d{2}[-/.]\d/.test(header[1])) {
      pending = { code: header[1], description: header[2].slice(0, 300) };
    }
    if (!amounts || !pending) continue;
    items.push({ ...pending, quantity: fiscalDecimal(amounts[1], 10), unit: amounts[2],
      unitPrice: fiscalDecimal(amounts[3], 10), total: fiscalDecimal(amounts[4]) });
    pending = null;
    if (items.length >= 100) break;
  }
  return items;
}

export function danfeRegions(words: OcrWord[], width: number, height: number) {
  const rows = spatialRows(words);
  const key = rows.find(row => /CHAVE\s+DE\s+ACESSO/i.test(clean(joined(row.words))) && row.y < height / 3);
  const item = rows.find(row => /(?:DADOS DOS .{0,12}UTOS|DESCRICAO DOS PRODUTOS)/.test(clean(joined(row.words)))
    && row.y > height * 0.32 && row.words[0].x < width * 0.22);
  const keyWord = key?.words.find(word => /CHAVE/.test(clean(word.text)));
  return {
    key: key && keyWord ? {
      x: Math.round(keyWord.x + keyWord.h), y: Math.round(key.y + keyWord.h * 0.56),
      width: Math.min(width - keyWord.x - keyWord.h, width * 0.41), height: Math.ceil(keyWord.h * 3.15),
    } : null,
    item,
  };
}

function fiscalTable(header: OcrWord[], rows: ReturnType<typeof spatialRows>): FiscalItem[] {
  const aliases: Record<string, keyof FiscalItem> = {
    COD: 'code', CODIGO: 'code', PROD: 'code', PRODUTO: 'code', DESCRICAO: 'description', NCM: 'ncm', NCMSH: 'ncm', CST: 'cst', CSOSN: 'cst', CFOP: 'cfop',
    UN: 'unit', UNID: 'unit', QUANT: 'quantity', QTDE: 'quantity', UNITARIO: 'unitPrice', DESC: 'discount',
    TOTAL: 'total', BC: 'icmsBase', ICMS: 'icms',
  };
  const columns = header.flatMap((word, i) => {
    const token = clean(word.text).replace(/[^A-Z]/g, '');
    if (token === 'PROD' && i && clean(header[i - 1].text).startsWith('DOS')) return [];
    const field = token.startsWith('DESCR') ? 'description' : aliases[token];
    return field ? [{ x: word.x + word.w / 2, field }] : [];
  }).sort((a, b) => a.x - b.x).filter((column, i, all) => all.findIndex(first => first.field === column.field) === i);
  if (columns.length < 5 || !columns.some(({ field }) => field === 'description')) return [];
  const byColumn = (word: OcrWord) => {
    const center = word.x + word.w / 2;
    for (let i = 0; i < columns.length - 1; i++) {
      const thisColumn = columns[i], next = columns[i + 1];
      const width = thisColumn.field === 'description' ? 0.76 : next.field === 'description' ? 0.22 : 0.5;
      if (center < thisColumn.x + (next.x - thisColumn.x) * width) return thisColumn.field;
    }
    return columns.at(-1)!.field;
  };
  const items: FiscalItem[] = [];
  for (const row of rows) {
    const text = clean(joined(row.words));
    if (/DADOS ADICIONAIS|RESERVADO AO FISCO|CALCULO DO ISS|INFORMACOES COMPLEM/.test(text)) break;
    const cells: Partial<Record<keyof FiscalItem, OcrWord[]>> = {};
    for (const word of row.words) {
      const column = byColumn(word);
      (cells[column] ??= []).push(word);
    }
    const value = (field: keyof FiscalItem) => joined(cells[field] ?? []).replace(/^[|[\] ]+|[|[\] ]+$/g, '');
    const number = (field: keyof FiscalItem) => moneyFromText(value(field)) || fiscalDecimal(value(field), 10);
    const code = value('code').match(/^[A-Z0-9][A-Z0-9._/-]{0,24}$/i)?.[0];
    const description = value('description').trim();
    if (isFiscalColumnHeading(description)) continue;
    if (!code || !/[A-Z]{2}/i.test(description)) {
      if (items.length && description && row.words.length < 8 && /[A-Z]{3}/i.test(description)) {
        const item = items.at(-1)!;
        item.notes = [item.notes, description].filter(Boolean).join(' ').slice(0, 400);
      }
      continue;
    }
    items.push({ code, description, ncm: value('ncm').match(/\b\d{8}\b/)?.[0], cst: value('cst').match(/\b\d{2,3}\b/)?.[0],
      cfop: value('cfop').match(/\b\d{4}\b/)?.[0], unit: value('unit').match(/^[\p{L}\d]{1,6}$/u)?.[0],
      quantity: number('quantity'), unitPrice: number('unitPrice'), discount: number('discount'), total: number('total'),
      icmsBase: number('icmsBase'), icms: number('icms') });
    if (items.length >= 100) break;
  }
  return items;
}

export function readDanfeLayout(fields: RecognizedDocumentFields, words: OcrWord[], width: number, height: number, codes: string[]) {
  const rows = spatialRows(words);
  const texts = rows.map(row => joined(row.words));
  const keyRegion = danfeRegions(words, width, height).key;
  const keyWords = keyRegion ? words.filter(word => /^\d{4}$/.test(word.text) && word.x >= keyRegion.x
    && word.y + word.h / 2 >= keyRegion.y - 5 && word.y < keyRegion.y + keyRegion.height).sort((a, b) => a.x - b.x) : [];
  const candidateLine = keyWords.length === 11 ? keyWords.map(word => word.text).join('') : '';
  const candidates = [candidateLine, ...texts.flatMap(line => line.match(/(?<!\d)(?:\d{4}[ .-]*){10}\d{4}(?!\d)/g) ?? [])]
    .map(candidate => candidate.replace(/\D/g, ''));
  const opticalKey = fiscalKeyFromCodes(codes);
  const accessKey = opticalKey || fields.accessKey || fiscalKeyFromCodes(candidates);
  if (fields.kind !== 'invoice' && fields.kind !== 'coupon' && fields.kind !== 'service' && !accessKey) return fields;
  const fiscal = emptyFiscalDocument();
  const confidence: ReadingConfidence = {};
  const result = { ...fields, kind: fields.kind === 'service' ? 'service' as const : accessKey.slice(20, 22) === '65' ? 'coupon' as const
    : fields.kind === 'coupon' ? 'coupon' as const : 'invoice' as const, fiscal, confidence };
  const fromKey = (path: string) => { confidence[path] = opticalKey ? 99 : 91; };
  if (accessKey) {
    result.accessKey = accessKey;
    result.taxId = accessKey.slice(6, 20);
    result.number = accessKey.slice(25, 34).replace(/^0+(?=\d)/, '');
    fiscal.issuer.taxId = result.taxId;
    fiscal.identity.series = String(Number(accessKey.slice(22, 25)));
    ['accessKey', 'taxId', 'number', 'issuer.taxId', 'identity.series'].forEach(fromKey);
  }
  const recipients = texts.findIndex(line => /DESTINATARIO\b|REMETENTE\s*(?:[/|]|DESTINATARIO)/.test(clean(line)));
  const taxes = texts.findIndex(line => /CALCULO D[OE] (?:IMPOS|[A-Z]{2,8}TO)|BASE DE CALCULO DO ICMS/.test(clean(line)));
  const scopeEnd = recipients > 0 ? rows[recipients].y : height * 0.33;
  const corporate = words.filter(word => word.y < scopeEnd && word.x < width * 0.48
    && word.y > height * 0.025);
  const nameRow = spatialRows(corporate).find(row => /\b(?:LTDA|LIMITADA|EIRELI|S\.A\.?|MEI)\b/.test(clean(joined(row.words))));
  if (!result.party && nameRow) {
    const nameWords = [...nameRow.words];
    while (nameWords.length > 2 && (nameWords[0].h > nameWords[1].h * 1.65
      || nameWords[1].x - nameWords[0].x - nameWords[0].w > width * 0.028)) nameWords.shift();
    const name = joined(nameWords).replace(/^[^\p{L}\d]+/u, '').replace(/\s+(DANFE|DOCUMENTO).*$/i, '').trim();
    if (name) { result.party = name; confidence.party = avg(nameRow.words); }
  }
  if (!accessKey) {
    const taxFromLine = texts.slice(0, recipients > 0 ? recipients : Math.ceil(rows.length / 3)).flatMap(line =>
      [...line.replace(/(?<=\d)\s+(?=[./-]\d)/g, '').matchAll(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g)])
      .map(match => documentTaxId(match[0])).filter(validFiscalTaxId);
    const choices = [...new Set(taxFromLine)];
    result.taxId = choices.length === 1 ? choices[0] : result.taxId.length === 14 ? result.taxId : '';
    const invoiceNumbers = [...new Set(texts.flatMap((line, index) => rows[index].y < scopeEnd
      ? [...line.matchAll(/(?:^|\s)N\s*\.?\s+(\d{1,3}(?:\.\d{3})+|\d{3,9})(?![.\d])/gi)].map(match => match[1].replace(/\./g, '')) : []))];
    if (!result.number && invoiceNumbers.length === 1) result.number = invoiceNumbers[0];
    fiscal.identity.series ||= texts.slice(0, 35).map(line => /\bSERIE\s+(\d{1,3})\b/.exec(clean(line))?.[1]).find(Boolean);
  }
  const natureRow = rows.findIndex(row => row.y < scopeEnd && /DA OPERACAO/.test(clean(joined(foremost(row.words, width * 0.3)))) && !row.words.some(word => /^\d{15}$/.test(word.text)));
  if (natureRow >= 0) {
    const value = rows[natureRow + 1] && joined(foremost(rows[natureRow + 1].words, width * 0.5));
    if (value && /[A-Z]{3}/i.test(value)) fiscal.identity.operationNature = value;
  }
  fiscal.issuer.name = result.party;
  if (!fiscal.issuer.taxId && validFiscalTaxId(result.taxId)) fiscal.issuer.taxId = result.taxId;
  const rightDates = rows.flatMap((row, index) => {
    if (row.y >= (taxes > 0 ? rows[taxes].y : height * 0.38) || row.y < height * 0.18) return [];
    const right = row.words.filter(word => word.x + word.w / 2 > width * 0.81);
    const date = dateFromText(joined(right));
    const explicit = /(?:DATA (?:DA |DE )?)?EMISS[ÃA]O/.test(clean(texts[index - 1] ?? ''));
    if (!date || (!explicit && /\d{2}:\d{2}:\d{2}/.test(texts[index]))) return [];
    if (accessKey && date.slice(2, 7).replace('-', '') !== accessKey.slice(2, 6)) return [];
    return [{ date, explicit, confidence: avg(right) }];
  });
  if (!result.issueDate && rightDates.length) {
    const picked = rightDates.find(date => date.explicit) ?? rightDates[0];
    result.issueDate = picked.date;
    confidence.issueDate = picked.confidence;
  }
  if (rightDates.length > 1) fiscal.identity.movementAt = rightDates[1].date;
  const protocolRows = rows.filter(row => row.y < scopeEnd && row.y > height * 0.12);
  for (const row of protocolRows) {
    const possible = joined(row.words.filter(word => word.x > width * 0.54));
    const match = /\b(\d{15,17})\s+(.+?\b\d{2}:\d{2}(?::\d{2})?)/.exec(possible);
    if (match && dateFromText(match[2])) {
      fiscal.identity.protocol = match[1];
      fiscal.identity.authorizedAt = dateFromText(match[2]) + 'T' + match[2].match(/\d{2}:\d{2}(?::\d{2})?/)?.[0];
      confidence['identity.protocol'] = avg(row.words);
      break;
    }
  }
  const nearby = (pattern: RegExp, start = 0, stop = rows.length, rightAligned = false) => {
    for (let index = start; index < stop; index++) {
      if (!pattern.test(clean(texts[index]))) continue;
      const row = rows[index];
      const first = row.words.find((_, index) => new RegExp('^(?:' + pattern.source.replace(/^\^/, '') + ')').test(clean(joined(row.words.slice(index, index + 7)))));
      if (!first) continue;
      const window = rows.slice(index, index + 4).flatMap(candidate => candidate.words.filter(word =>
        word.x >= first.x - 12 && word.x < first.x + width * 0.19 && Boolean(money(word))));
      const picked = rightAligned ? window.sort((left, right) => right.x - left.x)[0] : window[0];
      if (picked) return { value: money(picked), confidence: picked.confidence };
    }
    return null;
  };
  const totalLabels = {
    products: /^VALOR (?:TOTAL )?D[OE]S PROD/, freight: /^VALOR (?:DO |DE )?FRETE/,
    insurance: /^VALOR (?:DO |DE )?SEGURO/, discount: /^(?:VALOR D[EO] )?DESCONTO/,
    icms: /^VALOR D[OE] ICMS(?! ST)/, icmsSt: /^VALOR D[OE] ICMS ST/, ipi: /^VALOR D[OE] IPI/,
    icmsBase: /^BASE D[EO] CALCULO D[EO] ICMS(?! ST)/, icmsStBase: /^BASE D[EO] CALCULO D[EO] ICMS ST/,
  } as const;
  for (const [key, label] of Object.entries(totalLabels)) {
    const hit = nearby(new RegExp(label.source.slice(1)), Math.max(0, taxes - 1), rows.length, key === 'products');
    if (hit) { Object.assign(fiscal.totals, { [key]: hit.value }); confidence['totals.' + key] = hit.confidence; }
  }
  const total = nearby(/VALOR TOTAL (?:D[AO] NOTA|DA NF-E)|DA NOTA$/, Math.max(0, taxes - 1), rows.length, true);
  if (!result.total && total) { result.total = total.value; confidence.total = total.confidence; }
  const productHeader = rows.findIndex((row, index) => {
    if (row.y < height * .32 || !/DESCRIC|NCM|CSOSN|CFOP/.test(clean(texts[index]))) return false;
    const band = rows.slice(Math.max(0, index - 1), index + 4).filter(candidate => Math.abs(candidate.y - row.y) <= Math.max(row.h, candidate.h) * 1.8);
    const label = clean(joined(band.flatMap(candidate => candidate.words)));
    return /DESCRIC/.test(label) && /NCM|CSOSN|CFOP/.test(label) && /QUANT|QTDE|UNITARIO/.test(label);
  });
  if (productHeader >= 0) {
    const row = rows[productHeader];
    const band = rows.slice(Math.max(0, productHeader - 1), productHeader + 4).filter(candidate => Math.abs(candidate.y - row.y) <= Math.max(row.h, candidate.h) * 1.8);
    const last = Math.max(...band.map(candidate => candidate.y));
    const headers = band.flatMap(candidate => candidate.words).sort((a,b) => a.x - b.x);
    fiscal.items = fiscalTable(headers, rows.filter(candidate => candidate.y > last));
  }
  if (result.kind === 'coupon' && !fiscal.items.length) fiscal.items = readThermalItems(texts.join('\n'));
  if (taxes >= 0 && keyRegion) {
    const afterTax = rows.slice(taxes + 1, taxes + 11);
    const values = afterTax.flatMap(row => row.words).filter(word => money(word));
    const band = (left: number, right: number) => values.filter(word => word.x > width * left && word.x < width * right)
      .sort((a, b) => a.y - b.y);
    const corresponding = band(.83, .96);
    if (corresponding.length === 2 && corresponding[1].y - corresponding[0].y > 20) {
      if (!fiscal.totals.products) fiscal.totals.products = money(corresponding[0]);
      if (!result.total) { result.total = money(corresponding[1]); confidence.total = corresponding[1].confidence; }
    }
    const freight = band(.12, .17).at(-1);
    const icms = band(.33, .40)[0];
    if (freight && corresponding.length === 2 && !fiscal.totals.freight) fiscal.totals.freight = money(freight);
    if (icms && corresponding.length === 2 && !fiscal.totals.icms) fiscal.totals.icms = money(icms);
  }
  const recipientWords = recipients >= 0 ? rows.slice(recipients + 1, recipients + 11) : [];
  const buyerTax = recipientWords.flatMap(row => row.words).map(word => documentTaxId(word.text)).find(validFiscalTaxId);
  if (buyerTax) fiscal.recipient.taxId = buyerTax;
  const buyer = recipientWords.find(row => row.words.some(word => documentTaxId(word.text) === buyerTax));
  if (buyer) fiscal.recipient.name = joined(foremost(buyer.words, width * .5)).trim();
  if (!result.installments.length) for (const row of texts.slice(0, taxes > 0 ? taxes : 45)) {
    const payment = /\b(?:DIN|DUP|PARCELA)\s*[:=-]\s*([A-Z0-9]+).*?VENC(?:IMENTO)?[^\d]*([\d/.-]+).*?VALOR\s*[:=]?\s*(\d+[,.]\d{2})/i.exec(row);
    if (!payment || !dateFromText(payment[2])) continue;
    result.installments = [{ number: payment[1], dueDate: dateFromText(payment[2]), total: fiscalDecimal(payment[3]) }];
    result.dueDate ||= result.installments[0].dueDate;
    if (/^PIX\b/i.test(row)) result.method ||= 'PIX';
    break;
  }
  if (isFiscalColumnHeading(result.description)) result.description = '';
  if (fiscal.items.length === 1 && !result.description) result.description = fiscal.items[0].description ?? '';
  return result;
}
