import type { PDFPageProxy } from 'pdfjs-dist';
import type { Worker } from 'tesseract.js';
import { documentAssetPath } from '@/lib/finance-document-assets.mjs';
import { readItfBoleto } from '@/lib/finance-document-boleto';
import { interpretDocumentText, parseNFeXml, type RecognizedDocumentFields } from '@/lib/finance-document-fields';
import { danfeRegions, readDanfeLayout, spatialRows, type OcrWord } from '@/lib/finance-danfe';
import { isFiscalColumnHeading, mergeFiscalReadings } from '@/lib/finance-document-recovery';
import { fiscalArithmetic } from '@/lib/finance-fiscal-arithmetic';
import { newDocumentCanvas, prepareDocumentPhoto, withoutDocumentRules } from '@/lib/finance-document-image';
import { fiscalDecimal, recognizedConfidence, validFiscalAccessKey, validFiscalTaxId, type FiscalItem } from '@/lib/finance-fiscal-fields';

const assets = documentAssetPath + '/';
const maxTextPages = 16;
const maxOcrPages = 4;
export const documentAccept = '.jpg,.jpeg,.png,.webp,.pdf,.xml,image/jpeg,image/png,image/webp,application/pdf,application/xml';
export type DocumentProgress = (label: string, percent?: number) => void;
type Reading = { fields: RecognizedDocumentFields; warning: string };

type TextRun = { x: number; y: number; width: number; height: number; text: string };
const normalizeWord = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();

function cropped(canvas: HTMLCanvasElement, x: number, y: number, width: number, height: number) {
  const frame = newDocumentCanvas(Math.max(1, Math.ceil(width) + 24), Math.max(1, Math.ceil(height) + 24));
  const context = frame.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, frame.width, frame.height);
  context.drawImage(canvas, x, y, width, height, 12, 12, width, height);
  return frame;
}

function isolatedNumber(canvas: HTMLCanvasElement, x: number, y: number, width: number, height: number, threshold = 0) {
  const patch = cropped(canvas, x, y, width, height);
  const context = patch.getContext('2d', { willReadFrequently: true })!;
  const image = context.getImageData(0, 0, patch.width, patch.height);
  const { data } = image;
  const { width: w, height: h } = patch;
  for (let row = 0; row < h; row++) {
    let black = 0;
    for (let column = 0; column < w; column++) if (data[(row * w + column) * 4] < 125) black++;
    if (black > (w - 24) * .7) for (let column = 0; column < w; column++) {
      const index = (row * w + column) * 4;
      data.fill(255, index, index + 3);
    }
  }
  for (let column = 0; column < w && !threshold; column++) {
    let black = 0;
    for (let row = 0; row < h; row++) if (data[(row * w + column) * 4] < 125) black++;
    if (black > (h - 24) * .72) for (let row = 0; row < h; row++) {
      const index = (row * w + column) * 4;
      data.fill(255, index, index + 3);
    }
  }
  context.putImageData(image, 0, 0);
  const magnification = threshold ? 3 : 2;
  const enlarged = newDocumentCanvas(w * magnification, h * magnification);
  const output = enlarged.getContext('2d', { willReadFrequently: true })!;
  output.imageSmoothingQuality = 'high';
  output.drawImage(patch, 0, 0, enlarged.width, enlarged.height);
  if (threshold) {
    const raster = output.getImageData(0, 0, enlarged.width, enlarged.height);
    for (let index = 0; index < raster.data.length; index += 4) raster.data.fill(raster.data[index] < threshold ? 0 : 255, index, index + 3);
    output.putImageData(raster, 0, 0);
  }
  patch.width = 0;
  return enlarged;
}

function possibleKeys(groups: string[][]) {
  if (groups.length !== 11 || groups.some(group => !group.length)) return [];
  let possibilities = [''];
  for (const group of groups) {
    possibilities = possibilities.flatMap(prefix => group.map(block => prefix + block));
    if (possibilities.length > 128) return [];
  }
  return [...new Set(possibilities.filter(validFiscalAccessKey))];
}

function printedEight(canvas: HTMLCanvasElement, group: OcrWord, digit: number) {
  const advance = group.w / group.text.length;
  const width = Math.round(advance) + 2, height = group.h + 4;
  const pixels = canvas.getContext('2d', { willReadFrequently: true })!
    .getImageData(Math.round(group.x + digit * advance) - 1, group.y - 2, width, height).data;
  let votes = 0;
  for (const threshold of [32, 39, 44, 48, 52, 60, 72, 90, 115, 145, 175]) {
    const seen = new Uint8Array(width * height);
    const holes: number[] = [];
    for (let start = 0; start < seen.length; start++) {
      if (seen[start] || pixels[start * 4] < threshold) continue;
      const queue = [start];
      seen[start] = 1;
      let border = false;
      let sum = 0;
      for (let index = 0; index < queue.length; index++) {
        const at = queue[index], x = at % width, y = Math.floor(at / width);
        sum += y;
        if (x === 0 || x === width - 1 || y === 0 || y === height - 1) border = true;
        for (const next of [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, at - width, at + width]) {
          if (next < 0 || next >= seen.length || seen[next] || pixels[next * 4] < threshold) continue;
          seen[next] = 1;
          queue.push(next);
        }
      }
      if (!border) holes.push(sum / queue.length);
    }
    if (holes.length === 2 && Math.abs(holes[1] - holes[0]) > height * .2) votes++;
  }
  return votes >= 2;
}

function accessKeyGroup(canvas: HTMLCanvasElement, word: OcrWord, threshold: number) {
  const x = word.x - 2, y = word.y - 3, width = word.w + 4, height = word.h + 6;
  const source = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(x, y, width, height).data;
  const size = 160, scale = size / width, tall = Math.round(height * scale);
  const tile = newDocumentCanvas(size + 32, tall + 32);
  const context = tile.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, tile.width, tile.height);
  const output = context.createImageData(size, tall);
  const kernel = (offset: number) => {
    const n = Math.abs(offset);
    if (n < 1e-7) return 1;
    if (n >= 3) return 0;
    const angle = Math.PI * n;
    return Math.sin(angle) * Math.sin(angle / 3) / (angle * angle / 3);
  };
  for (let row = 0; row < tall; row++) for (let col = 0; col < size; col++) {
    const sx = (col + .5) / scale - .5;
    const sy = (row + .5) * height / tall - .5;
    let gray = 0, weight = 0;
    for (let j = Math.floor(sy) - 2; j <= Math.floor(sy) + 3; j++) for (let i = Math.floor(sx) - 2; i <= Math.floor(sx) + 3; i++) {
      const power = kernel(sx - i) * kernel(sy - j);
      const px = Math.max(0, Math.min(width - 1, i));
      const py = Math.max(0, Math.min(height - 1, j));
      gray += source[(py * width + px) * 4] * power;
      weight += power;
    }
    const at = (row * size + col) * 4;
    output.data.fill(gray / weight < threshold ? 0 : 255, at, at + 3);
    output.data[at + 3] = 255;
  }
  context.putImageData(output, 16, 16);
  return tile;
}

function itemCells(canvas: HTMLCanvasElement, description: OcrWord, quantity: OcrWord) {
  const left = Math.max(0, Math.round(description.x - canvas.width * .045));
  const right = Math.min(canvas.width, Math.round(quantity.x + quantity.w));
  const top = Math.max(0, Math.round(description.y - canvas.height * .035));
  const width = right - left;
  const height = Math.min(canvas.height - top, Math.round(canvas.height * .1));
  if (width < 100 || height < 60) return null;
  const pixels = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(left, top, width, height).data;
  const dark = (x: number, y: number) => pixels[(y * width + x) * 4] < 105;
  const headerX = description.x + description.w / 2 - left;
  const headerY = description.y + Math.min(description.h, canvas.height * .01) / 2 - top;
  const lineScore = (y: number, slope: number) => {
    let count = 0;
    for (let x = 3; x < width; x += 4) if (dark(x, Math.round(y + slope * (x - headerX)))) count++;
    return count / Math.ceil(width / 4);
  };
  let divider = 0, slope = 0, strength = .48;
  for (let angle = -30; angle <= 30; angle++) {
    const candidateSlope = angle / 250;
    for (let y = Math.round(headerY + 4); y < headerY + canvas.height * .025; y++) {
      const score = lineScore(y, candidateSlope);
      if (score > strength) { divider = y; slope = candidateSlope; strength = score; }
    }
  }
  if (!divider) return null;
  const minimum = Math.round(canvas.height * .014);
  const limit = Math.min(height - 1, divider + Math.round(canvas.height * .05));
  let bottom = 0;
  for (let y = divider + minimum; y < limit; y++) {
    if (lineScore(y, slope) < .52) continue;
    bottom = y;
    for (let row = y + 1; row < Math.min(y + 4, limit); row++) {
      if (lineScore(row, slope) > lineScore(bottom, slope)) bottom = row;
    }
    break;
  }
  if (!bottom) return null;
  const bars: number[] = [];
  for (let x = 0; x < width; x++) {
    let black = 0;
    for (let y = divider - minimum; y < bottom; y++) if (dark(x, Math.round(y + slope * (x - headerX)))) black++;
    if (black < (bottom - divider + minimum) * .62) continue;
    if ((bars.at(-1) ?? -20) < x - Math.max(6, Math.round(canvas.width * .007))) bars.push(x);
  }
  const afterHeader = bars.findIndex(x => x > headerX);
  if (afterHeader < 1 || bars.length < afterHeader + 5) return null;
  const bounds = bars.slice(afterHeader - 1, afterHeader + 5);
  if (bounds.at(-1)! > quantity.x - left || bounds[1] - bounds[0] < (bounds[2] - bounds[1]) * 1.6) return null;

  const cell = (index: number, threshold = index ? 0 : 135) => {
    const x = bounds[index] + 5;
    const w = bounds[index + 1] - x - 3;
    const inset = index ? Math.round((bottom - divider) * .19) : 0;
    const h = bottom - divider - 4 - inset * 2;
    const tile = newDocumentCanvas((w + 16) * 2, (h + 14) * 2);
    const ctx = tile.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, tile.width, tile.height);
    ctx.scale(2, 2);
    for (let col = 0; col < w; col++) {
      const y = Math.round(top + divider + 2 + inset + slope * (x + col - headerX));
      ctx.drawImage(canvas, left + x + col, y, 1, h, 8 + col, 7, 1, h);
    }
    if (threshold) {
      const raster = ctx.getImageData(0, 0, tile.width, tile.height);
      for (let at = 0; at < raster.data.length; at += 4) {
        raster.data.fill(raster.data[at] < threshold ? 0 : 255, at, at + 3);
      }
      ctx.putImageData(raster, 0, 0);
    }
    return tile;
  };
  return { cell };
}

function itemBand(canvas: HTMLCanvasElement, words: OcrWord[]) {
  const caption = danfeRegions(words, canvas.width, canvas.height).item;
  if (!caption) return null;
  const headerWords = words.filter(word => word.y > caption.y + 8 && word.y < caption.y + canvas.height * 0.0375);
  const description = headerWords.find(word => normalizeWord(word.text).startsWith('DESCRIC'));
  const quantity = headerWords.find(word => /^QUANT|^QTDE/.test(normalizeWord(word.text)));
  const unitPrice = headerWords.find(word => /UNITARIO/.test(normalizeWord(word.text)));
  const totals = headerWords.filter(word => normalizeWord(word.text).startsWith('TOTAL') && word.x > canvas.width / 2);
  if (!description || !quantity || !unitPrice || !totals.length) return null;
  const code = headerWords.find(word => /^PROD\b/.test(normalizeWord(word.text)) && word.x < description.x);
  const firstCell = code ?? { ...description, x: description.x * 0.56, w: 20 };
  const xCode = (caption.words[0].x + description.x * .82) / 2;
  const fields = [
    { name: 'code', anchor: firstCell, x: xCode, extra: canvas.width * .022 },
    { name: 'quantity', anchor: quantity, x: quantity.x + quantity.w / 2, extra: canvas.width * .019 },
    { name: 'unitPrice', anchor: unitPrice, x: unitPrice.x + unitPrice.w * .73, extra: canvas.width * .023 },
    { name: 'total', anchor: totals[0], x: totals[0].x + totals[0].w * .65, extra: canvas.width * .022 },
  ] as const;
  const lineHeight = Math.max(36, Math.round(canvas.height * .032));
  const board = newDocumentCanvas(160, lineHeight * fields.length);
  const context = board.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, board.width, board.height);
  fields.forEach(({ anchor, x, extra }, index) => {
    const top = anchor.y + anchor.h + 9;
    const height = lineHeight - 14;
    context.drawImage(canvas, x - extra, top, extra * 2, height, 80 - extra, index * lineHeight + 6, extra * 2, height);
  });
  const productWords = words.filter(word => word.x >= description.x - 55 && word.x < quantity.x - canvas.width * .22
    && word.y > description.y + description.h * 1.2 && word.y < description.y + canvas.height * .051);
  const names = spatialRows(productWords).slice(0, 3);
  const product = names[0] ? names.slice(0, 2).flatMap(row => row.words).filter(word => /[\p{L}\d]/u.test(word.text))
    .map(word => word.text).join(' ').replace(/[|[\]]/g, '').trim() : '';
  const continuation = names[0] ? {
    x: Math.max(0, Math.round(Math.min(...names[0].words.map(word => word.x)) - 4)),
    y: Math.round(Math.min(...names[0].words.map(word => word.y))),
    width: Math.round(quantity.x - canvas.width * .21 - Math.min(...names[0].words.map(word => word.x))),
    height: Math.round(canvas.height * .028),
  } : null;
  return { board, fields, lineHeight, product, continuation, cells: itemCells(canvas, description, quantity) };
}

function documentLines(runs: TextRun[]) {
  const rows: { y: number; height: number; runs: TextRun[] }[] = [];
  for (const run of runs.sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (!row || run.y - row.y > Math.max(2, Math.min(row.height, run.height) * 0.48)) {
      rows.push({ y: run.y, height: run.height, runs: [run] });
    } else row.runs.push(run);
  }
  return rows.map(row => {
    let text = '';
    let right = 0;
    for (const run of row.runs.sort((a, b) => a.x - b.x)) {
      if (text) text += run.x - right > Math.max(8, row.height * 1.25) ? '   ' : ' ';
      text += run.text;
      right = run.x + run.width;
    }
    return text;
  }).join('\n');
}

export function documentFileKind(file: Pick<File, 'name' | 'type'>) {
  const ext = file.name.split('.').at(-1)?.toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'xml') return 'xml';
  return ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' ? 'image' : null;
}

export async function fingerprintDocument(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export async function openDocumentPdf(file: File, signal: AbortSignal) {
  const pdfUrl = assets + 'pdf/pdf.module.js';
  const pdfjs = await import(/* webpackIgnore: true */ pdfUrl) as typeof import('pdfjs-dist');
  signal.throwIfAborted();
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = assets + 'pdf/pdf.worker.module.js';
  const task = pdfjs.getDocument({
    data,
    cMapUrl: assets + 'pdf/cmaps/', standardFontDataUrl: assets + 'pdf/standard_fonts/',
    wasmUrl: assets + 'pdf/wasm/', iccUrl: assets + 'pdf/iccs/',
    enableXfa: false, maxImageSize: 25_000_000, canvasMaxAreaInBytes: 32_000_000,
  });
  const close = async () => {
    signal.removeEventListener('abort', cancel);
    await task.destroy().catch(() => undefined);
  };
  const cancel = () => void close();
  signal.addEventListener('abort', cancel, { once: true });
  try { return { pdf: await task.promise, close }; }
  catch (error) { await close(); throw error; }
}

export async function renderDocumentPdfPage(page: PDFPageProxy, canvas: HTMLCanvasElement, maxSide: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(3, maxSide / Math.max(original.width, original.height)) });
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const task = page.render({ canvas, viewport, background: 'white', annotationMode: 0 });
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try { await task.promise; }
  finally { signal.removeEventListener('abort', cancel); }
}

async function readPdfPage(page: PDFPageProxy, signal: AbortSignal) {
  const reader = page.streamTextContent().getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener('abort', cancel, { once: true });
  const runs: TextRun[] = [];
  const viewport = page.getViewport({ scale: 1 });
  const contents = () => ({
    text: documentLines(runs), width: viewport.width, height: viewport.height,
    words: runs.map(run => ({ x: run.x, y: run.y + viewport.height - run.height, w: run.width, h: run.height,
      text: run.text, confidence: 94 })),
  });
  let characters = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return contents();
      for (const item of value.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        runs.push({ x: item.transform[4], y: -item.transform[5], width: item.width, height: item.height, text: item.str.trim() });
        characters += item.str.length;
        if (characters >= 40_000) { cancel(); return contents(); }
      }
    }
  } finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
}

function readPrintedBarcode(canvas: HTMLCanvasElement, signal: AbortSignal) {
  signal.throwIfAborted();
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return '';
  const { width, height } = canvas;
  return readItfBoleto(context.getImageData(0, 0, width, height).data, width, height);
}

function shouldReadBarcode(fields: RecognizedDocumentFields) {
  return (!fields.kind || fields.kind === 'boleto') && !fields.barcode;
}

async function fiscalOpticalCodes(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const { BinaryBitmap, Code128Reader, DecodeHintType, HybridBinarizer, QRCodeReader, RGBLuminanceSource } = await import('@zxing/library');
  signal.throwIfAborted();
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const hints = new Map([[DecodeHintType.TRY_HARDER, true]]);
  const results: string[] = [];
  for (const height of [Math.max(1, Math.round(canvas.height * 0.26)), canvas.height]) {
    signal.throwIfAborted();
    const pixels = context.getImageData(0, 0, canvas.width, height).data;
    const gray = new Uint8ClampedArray(canvas.width * height);
    for (let index = 0; index < gray.length; index++) gray[index] = (pixels[index * 4] + pixels[index * 4 + 1] + pixels[index * 4 + 2]) / 3;
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(gray, canvas.width, height)));
    for (const decoder of [new Code128Reader(), new QRCodeReader()]) {
      try { results.push(decoder.decode(bitmap, hints).getText()); }
      catch { /* An image can legitimately have no readable optical code. */ }
    }
    if (results.some(code => validFiscalAccessKey(code))) break;
  }
  return results;
}

function assembleReading(fields: RecognizedDocumentFields, warning = '', score = 94): Reading {
  if (!warning && fields.kind === 'boleto' && (!fields.barcode || !fields.total || !fields.dueDate)) {
    warning = 'Confira a linha digitável, o valor e o vencimento no boleto original. Os dados sem confirmação ficaram em branco.';
  }
  const baseline = fields.fiscal && score !== 100 ? Math.min(score, 60) : score;
  const confidence = recognizedConfidence(fields, fields.fiscal, baseline);
  for (const [path, value] of Object.entries(fields.confidence ?? {})) {
    if (Object.hasOwn(confidence, path)) confidence[path] = value;
  }
  if (!warning && fields.fiscal && (!fields.party || !fields.total || !fields.issueDate ||
    (fields.kind === 'invoice' && !fields.fiscal.items.length))) {
    warning = 'A nota fiscal tem campos essenciais ou produtos não identificados. Confira os dados com o original.';
  }
  const arithmeticIssues = fiscalArithmetic(fields);
  for (const issue of arithmeticIssues) for (const path of issue.paths) {
    if (Object.hasOwn(confidence, path)) confidence[path] = Math.min(confidence[path], 49);
  }
  if (arithmeticIssues.length) warning = [warning, 'A conferência matemática apontou divergências: ' + arithmeticIssues.map(issue => issue.message).join(' ')].filter(Boolean).join(' ');
  if (fields.accessKey && !validFiscalAccessKey(fields.accessKey)) confidence.accessKey = Math.min(39, score);
  if (fields.taxId && !validFiscalTaxId(fields.taxId)) confidence.taxId = Math.min(49, score);
  return { fields: { ...fields, confidence }, warning };
}

export async function readFinanceDocument(file: File, signal: AbortSignal, progress: DocumentProgress): Promise<Reading> {
  const kind = documentFileKind(file);
  if (!kind) throw new Error('Selecione JPEG, PNG, WEBP, PDF ou XML fiscal.');
  if (kind === 'xml') {
    progress('Lendo dados da nota fiscal', 40);
    const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    signal.throwIfAborted();
    return assembleReading(parseNFeXml(data), '', 100);
  }

  let worker: Worker | null = null;
  let openedPdf: Awaited<ReturnType<typeof openDocumentPdf>> | null = null;
  let failWorker: ((error: Error) => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => { failWorker = reject; });
  void interrupted.catch(() => undefined);
  const stop = () => {
    if (worker) void worker.terminate().catch(() => undefined);
    worker = null;
  };
  const abort = () => { stop(); failWorker?.(new DOMException('Leitura interrompida', 'AbortError')); };
  signal.addEventListener('abort', abort, { once: true });
  const scan = async (canvas: HTMLCanvasElement, label: string, start: number, range: number, segmentation?: string, whitelist = '',
    rectangle?: { left: number; top: number; width: number; height: number }) => {
    if (!worker) {
      const { createWorker, OEM, PSM } = await import('tesseract.js');
      signal.throwIfAborted();
      const creating = createWorker('por', OEM.LSTM_ONLY, {
        workerPath: assets + 'ocr/worker.min.js', corePath: assets + 'ocr', langPath: assets + 'ocr',
        workerBlobURL: false, legacyCore: false, legacyLang: false, cachePath: 'ar-gestor-documentos-v1',
        logger: message => {
          if (signal.aborted) return;
          if (message.status !== 'recognizing text') progress('Preparando o reconhecedor em português', start);
        },
        errorHandler: () => failWorker?.(new Error('O reconhecedor de texto não pôde ser carregado.')),
      });
      void creating.then(ready => {
        if (signal.aborted) void ready.terminate().catch(() => undefined);
      }).catch(() => undefined);
      worker = await Promise.race([creating, interrupted]);
      if (signal.aborted) { stop(); signal.throwIfAborted(); }
      segmentation ??= PSM.SPARSE_TEXT;
    }
    await Promise.race([worker.setParameters({ tessedit_pageseg_mode: (segmentation ?? '11') as import('tesseract.js').PSM,
      preserve_interword_spaces: '0', user_defined_dpi: '200', tessedit_char_whitelist: whitelist }), interrupted]);
    progress(label, start + range / 3);
    signal.throwIfAborted();
    const result = await Promise.race([worker.recognize(canvas, { rectangle, rotateAuto: !segmentation || segmentation === '11' }, { text: true, blocks: true }), interrupted]);
    signal.throwIfAborted();
    progress(label, start + range);
    const words: OcrWord[] = result.data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.flatMap(line =>
      line.words.filter(word => word.text.trim()).map(word => ({
        x: word.bbox.x0, y: word.bbox.y0, w: word.bbox.x1 - word.bbox.x0, h: word.bbox.y1 - word.bbox.y0,
        text: word.text, confidence: Math.round(word.confidence),
      }))))) ?? [];
    const runs = words.map(word => ({ x: word.x, y: word.y + word.h, width: word.w, height: word.h, text: word.text }));
    return { text: runs.length ? documentLines(runs) : result.data.text, confidence: result.data.confidence, words };
  };
  try {
    if (kind === 'image') {
      progress('Preparando a imagem', 5);
      const image = await prepareDocumentPhoto(file, signal);
      try {
        const first = await scan(image, 'Reconhecendo o texto da imagem', 15, 50);
        const parsed = interpretDocumentText(first.text);
        const regions = danfeRegions(first.words, image.width, image.height);
        const codes: string[] = [];
        if (regions.key) {
          const key = regions.key;
          const area = cropped(image, key.x - 12, Math.max(0, key.y - image.height * .06), key.width, image.height * .051);
          try { codes.push(...await fiscalOpticalCodes(area, signal)); }
          finally { area.width = 0; area.height = 0; }
        }
        if (!codes.some(validFiscalAccessKey) && ['invoice', 'coupon', 'service', ''].includes(parsed.kind)) {
          codes.push(...await fiscalOpticalCodes(image, signal));
        }
        if (regions.key && !codes.some(validFiscalAccessKey)) {
          const key = regions.key;
          const cut = cropped(image, key.x, key.y, key.width, key.height);
          try {
            const reading = await scan(cut, 'Conferindo a chave de acesso', 65, 8, '7', '0123456789 ');
            const value = reading.text.replace(/\D/g, '');
            if (validFiscalAccessKey(value)) parsed.accessKey = value;
            else {
              const focused = reading.words.filter(word => /^\d{4}$/.test(word.text)).sort((a, b) => a.x - b.x);
              if (focused.length === 11) {
                const whole = first.words.filter(word => /^\d{4}$/.test(word.text) && word.x > key.x - 10 && word.x < key.x + key.width
                  && word.y >= key.y - 14 && word.y < key.y + key.height).sort((a, b) => a.x - b.x);
                const aligned = whole.length === focused.length && whole.filter((word, index) => word.text === focused[index].text).length >= 8;
                const alternatives = focused.map((word, index) => [...new Set(aligned ? [word.text, whole[index].text] : [word.text])]);
                const clarify = () => {
                  let candidates = possibleKeys(alternatives);
                  if (candidates.length > 1) for (let position = 0; position < 44; position++) {
                    const digits = new Set(candidates.map(candidate => candidate[position]));
                    if (digits.size === 2 && digits.has('8') && printedEight(cut, focused[Math.floor(position / 4)], position % 4)) {
                      candidates = candidates.filter(candidate => candidate[position] === '8');
                    }
                  }
                  return candidates.length === 1 ? candidates[0] : '';
                };
                let verified = clarify();
                for (const index of [10, ...focused.map((word, i) => ({ i, confidence: word.confidence }))
                  .sort((a, b) => a.confidence - b.confidence).slice(0, 2).map(item => item.i)].filter((value, at, all) => all.indexOf(value) === at)) {
                  if (verified) break;
                  const word = focused[index];
                  for (const level of [75, 58, 105]) {
                    const patch = accessKeyGroup(cut, word, level);
                    try {
                      const detail = await scan(patch, 'Conferindo dígitos impressos da chave', 69, 2, '6', '0123456789');
                      const block = detail.text.replace(/\D/g, '');
                      if (/^\d{4}$/.test(block)) alternatives[index].push(block);
                      if (/^\d{5}$/.test(block)) alternatives[index].push(block.slice(0, 4), block.slice(1));
                      alternatives[index] = [...new Set(alternatives[index])];
                    } finally { patch.width = 0; patch.height = 0; }
                  }
                  verified = clarify();
                }
                if (verified) parsed.accessKey = verified;
              }
            }
          } finally { cut.width = 0; cut.height = 0; }
        }
        const fields = readDanfeLayout(parsed, first.words, image.width, image.height, codes);
        let result = first;
        let reviewed = fields;
        let recoveryWarning = '';
        if (fields.fiscal && !fields.fiscal.items.length && regions.item) {
          const band = itemBand(image, first.words);
          if (band) try {
            const line: FiscalItem = { description: band.product };
            const marks: Record<string, number> = {};
            for (const [index, { name }] of band.fields.entries()) {
              const tile = isolatedNumber(band.board, 29, index * band.lineHeight, 102, band.lineHeight);
              try {
                const recognized = name === 'code'
                  ? await scan(band.board, 'Conferindo o código do produto', 73, 3, '6', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._/-',
                    { left: 30, top: index * band.lineHeight, width: 93, height: band.lineHeight - 13 })
                  : await scan(tile, 'Conferindo valores da tabela', 73 + index * 3, 3, '6', '0123456789,. ');
                let value = recognized.text.trim();
                if (name === 'total' && recognized.words.length === 1 && fields.fiscal.totals.products?.length === value.length) {
                  const printed = fields.fiscal.totals.products;
                  const differing = value.split('').flatMap((digit, index) => digit !== printed[index] ? [index] : []);
                  if (differing.length === 1 && printed[differing[0]] === '8' && /^[0-9]+,\d{2}$/.test(value)
                    && printedEight(tile, recognized.words[0], differing[0])) value = printed;
                }
                const accepted = name === 'code' ? /^[A-Z0-9][A-Z0-9._/-]{0,24}$/i.test(value)
                  : name === 'quantity' ? /^\d+(?:[,.]\d+)?$/.test(value) : /^\d+[,.]\d{2,10}$/.test(value);
                if (accepted) {
                  line[name] = name === 'code' ? value : fiscalDecimal(value, 10);
                  marks['items.0.' + name] = recognized.confidence;
                }
              } finally { tile.width = 0; tile.height = 0; }
            }
            if (line.description && !isFiscalColumnHeading(line.description) && (line.code || line.quantity || line.unitPrice)) {
              const productTotal = fields.fiscal.totals.products;
              if (productTotal && line.total !== productTotal) {
                delete line.total;
                delete marks['items.0.total'];
                const at = band.fields.findIndex(field => field.name === 'total');
                for (const threshold of [0, 85, 115]) {
                  const tile = threshold ? isolatedNumber(band.board, 29, at * band.lineHeight, 102, band.lineHeight, threshold)
                    : cropped(band.board, 38, at * band.lineHeight + 21, 91, band.lineHeight - 25);
                  try {
                    const localized = await scan(tile, 'Conferindo o total impresso da linha', 85, 3, '6', '0123456789,. ');
                    const printed = localized.text.trim();
                    if (/^\d+[,.]\d{2}$/.test(printed) && fiscalDecimal(printed) === productTotal) {
                      line.total = fiscalDecimal(printed);
                      marks['items.0.total'] = localized.confidence;
                      break;
                    }
                  } finally { tile.width = 0; tile.height = 0; }
                }
              }
              const area = band.continuation;
              if (band.cells || (area && area.width > 40)) {
                const tile = band.cells?.cell(0) ?? cropped(image, area!.x, area!.y, area!.width, area!.height);
                try {
                  const details = await scan(tile, 'Lendo a descrição complementar', 88, 5, '6');
                  const rows = details.text.split(/\r?\n/).map(value => value.replace(/[|[\]]/g, ' ').trim()).filter(Boolean);
                  const [main, ...additional] = rows;
                  let description = main && /^[\p{L}\d]/u.test(main) && /\p{L}{3}/u.test(main) ? main : '';
                  if (band.cells && description) {
                    const raw = band.cells.cell(0, 0);
                    try {
                      const model = spatialRows(details.words)[0]?.words.find(word => /^[\dOIS]{3,6}$/.test(word.text)
                        && /\d/.test(word.text) && /[OIS]/.test(word.text));
                      if (model) {
                        const glyphs = cropped(raw, model.x - 2, model.y - 2, model.w + 4, model.h + 4);
                        try {
                          const read = await scan(glyphs, 'Conferindo a referência do produto', 90, 2, '7', '0123456789');
                          const candidate = model.text.replace(/O/g, '0').replace(/I/g, '1').replace(/S/g, '5');
                          if (read.text.trim() === candidate && read.confidence >= 50) description = description.replace(model.text, candidate);
                        } finally { glyphs.width = 0; glyphs.height = 0; }
                      }
                      const notes = await scan(raw, 'Conferindo o complemento do item', 91, 2, '6');
                      const continuation = notes.text.split(/\r?\n/).slice(1).map(value => value.trim()).filter(Boolean);
                      if (continuation.length && /[\p{L}\d]{3}/u.test(continuation[0])) additional.splice(0, additional.length, ...continuation);
                    } finally { raw.width = 0; raw.height = 0; }
                  }
                  if (description && additional.some(value => /[\p{L}\d]{3}/u.test(value))) {
                    const firstWords = normalizeWord(line.description ?? '').split(/\s+/).slice(0, 2);
                    if (firstWords.every(word => word && normalizeWord(description).includes(word))) {
                      line.description = description.slice(0, 300);
                      marks['items.0.description'] = Math.min(details.confidence, 74);
                    }
                    line.notes = additional.join(' ').replace(/\s+/g, ' ').slice(0, 400);
                    marks['items.0.notes'] = Math.min(details.confidence, 65);
                  }
                } finally { tile.width = 0; tile.height = 0; }
              }
              if (band.cells) {
                const columns = [
                  ['ncm', /^\d{8}$/, 0], ['cst', /^\d{2,3}$/, 0], ['cfop', /^[123567]\d{3}$/, 85], ['unit', /^[\p{L}]{1,6}$/u, 105],
                ] as const;
                for (const [index, [name, pattern, contrast]] of columns.entries()) {
                  const tile = band.cells.cell(index + 1, contrast);
                  try {
                    const value = await scan(tile, 'Conferindo os campos fiscais do item', 93, 2, '7', name === 'unit' ? '' : '0123456789');
                    const text = value.text.trim().replace(/[’']$/, '');
                    if (pattern.test(text) && value.confidence >= 35) {
                      line[name] = text;
                      marks['items.0.' + name] = value.confidence;
                    }
                  } finally { tile.width = 0; tile.height = 0; }
                }
              }
              fields.fiscal.items = [line];
              if (!fields.description || (fields.description.trim().split(/\s+/).length === 1 && line.description.includes(' '))) {
                fields.description = line.description;
                marks.description = marks['items.0.description'] ?? Math.min(first.confidence, 74);
              }
              fields.confidence = { ...fields.confidence, ...marks };
            }
          } finally { band.board.width = 0; band.board.height = 0; }
        }
        if (fields.fiscal && (!fields.total || !fields.party || !fields.issueDate || (fields.kind === 'invoice' && !fields.fiscal.items.length) || fiscalArithmetic(fields).length)) {
          const flat = withoutDocumentRules(image);
          try {
            result = await scan(flat, 'Conferindo a estrutura da nota fiscal', 65, 29);
            const second = readDanfeLayout(interpretDocumentText(result.text), result.words, flat.width, flat.height, codes);
            if (second.fiscal) {
              const recovered = mergeFiscalReadings(fields, second);
              reviewed = recovered.fields;
              if (recovered.needsReview) recoveryWarning = 'As leituras da nota fiscal divergiram. Confira os campos sinalizados com o original.';
            }
          } finally { flat.width = 0; flat.height = 0; }
        }
        const barcode = shouldReadBarcode(reviewed) ? readPrintedBarcode(image, signal) : '';
        return assembleReading(barcode ? interpretDocumentText(first.text, [barcode]) : reviewed,
          recoveryWarning || (result.confidence < 70 || result.text.trim().length < 30
            ? 'A leitura da imagem tem baixa confiança. Confira os dados com o original.' : ''), Math.min(87, Math.round(result.confidence)));
      } finally { image.width = 0; image.height = 0; }
    }
    progress('Abrindo PDF', 5);
    openedPdf = await openDocumentPdf(file, signal);
    const { pdf } = openedPdf;
    const pageLimit = Math.min(pdf.numPages, maxTextPages);
    const pages: string[] = [];
    const barcodes: string[] = [];
    const fiscalPages: RecognizedDocumentFields[] = [];
    let ocrPages = 0;
    let incomplete = pdf.numPages > pageLimit;
    let uncertain = false;
    for (let index = 1; index <= pageLimit; index += 1) {
      signal.throwIfAborted();
      const name = 'Página ' + index + ' de ' + pageLimit;
      const page = await pdf.getPage(index);
      const pass = 88 / pageLimit;
      const position = 8 + (index - 1) * pass;
      progress('Lendo ' + name.toLowerCase(), position);
      const pageText = await readPdfPage(page, signal);
      let text = pageText.text;
      let fields = readDanfeLayout(interpretDocumentText(text), pageText.words, pageText.width, pageText.height, []);
      const needsOcr = text.replace(/\s/g, '').length < 45 || !(fields.total || fields.taxId || fields.accessKey || fields.barcode || fields.dueDate) || Boolean(fields.fiscal && (!fields.total || !fields.party || !fields.issueDate || (fields.kind === 'invoice' && !fields.fiscal.items.length)));
      if (needsOcr && ocrPages >= maxOcrPages) incomplete = true;
      const runOcr = needsOcr && ocrPages < maxOcrPages;
      if (runOcr || fields.kind === 'boleto' && shouldReadBarcode(fields)) {
        const canvas = newDocumentCanvas(1, 1);
        try {
          await renderDocumentPdfPage(page, canvas, 2000, signal);
          if (runOcr) {
            ocrPages += 1;
            const recognized = await scan(canvas, 'Reconhecendo a ' + name.toLowerCase(), position, pass);
            if (recognized.text.trim().length > text.trim().length || interpretDocumentText(recognized.text).kind) {
              text = recognized.text;
              const rescanned = readDanfeLayout(interpretDocumentText(text), recognized.words, canvas.width, canvas.height, []);
              if (fields.fiscal && rescanned.fiscal) {
                const recovered = mergeFiscalReadings(fields, rescanned);
                fields = recovered.fields;
                if (recovered.needsReview) uncertain = true;
              } else if (!fields.fiscal) fields = rescanned;
            }
            if (recognized.confidence < 70) uncertain = true;
          }
          if (shouldReadBarcode(fields)) {
            const code = readPrintedBarcode(canvas, signal);
            if (code) barcodes.push(code);
          }
        } finally { canvas.width = 0; canvas.height = 0; }
      }
      if (fields.fiscal) fiscalPages.push(fields);
      pages.push(text);
      page.cleanup();
    }
    const interpreted = interpretDocumentText(pages.join('\n'), barcodes);
    const primary = fiscalPages.find(item => item.accessKey) ?? fiscalPages[0];
    const consistent = fiscalPages.filter(item => !item.accessKey || !primary?.accessKey || item.accessKey === primary.accessKey);
    const parsed = primary?.fiscal ? {
      ...interpreted, ...Object.fromEntries(Object.entries(primary).filter(([key, value]) => value && !['fiscal', 'confidence', 'installments'].includes(key))),
      installments: primary.installments.length ? primary.installments : interpreted.installments,
      fiscal: { ...primary.fiscal, items: consistent.flatMap(item => item.fiscal?.items ?? []).slice(0, 200) },
      confidence: primary.confidence,
    } : interpreted;
    return assembleReading(parsed, incomplete
      ? 'O reconhecimento cobre até 16 páginas, sendo até 4 digitalizadas. Confira as páginas restantes no original.'
      : uncertain ? 'Uma ou mais páginas tiveram leitura incerta. Confira os dados com o PDF original.' : '');
  } finally {
    stop();
    signal.removeEventListener('abort', abort);
    await openedPdf?.close();
  }
}
