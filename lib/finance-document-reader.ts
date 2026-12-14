import type { PDFPageProxy } from 'pdfjs-dist';
import type { Worker } from 'tesseract.js';
import { documentAssetPath } from '@/lib/finance-document-assets.mjs';
import { readItfBoleto } from '@/lib/finance-document-boleto';
import { interpretDocumentText, parseNFeXml, type RecognizedDocumentFields } from '@/lib/finance-document-fields';

const assets = documentAssetPath + '/';
const maxTextPages = 16;
const maxOcrPages = 4;
export const documentAccept = '.jpg,.jpeg,.png,.pdf,.xml,image/jpeg,image/png,application/pdf,application/xml';
export type DocumentProgress = (label: string, percent?: number) => void;
type Reading = { fields: RecognizedDocumentFields; warning: string };

type TextRun = { x: number; y: number; width: number; height: number; text: string };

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
  return ext === 'png' || ext === 'jpg' || ext === 'jpeg' ? 'image' : null;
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
  let characters = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return documentLines(runs);
      for (const item of value.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        runs.push({ x: item.transform[4], y: -item.transform[5], width: item.width, height: item.height, text: item.str.trim() });
        characters += item.str.length;
        if (characters >= 40_000) { cancel(); return documentLines(runs); }
      }
    }
  } finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
}

async function canvasFromPhoto(file: File, signal: AbortSignal) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 25_000_000) {
      throw new Error('A imagem é grande demais. Use uma foto com até 25 megapixels.');
    }
    const canvas = document.createElement('canvas');
    const scale = Math.min(2, 2000 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Não foi possível preparar a imagem neste navegador.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = pixels.data;
    const light = (i: number) => (data[i] * 54 + data[i + 1] * 183 + data[i + 2] * 19) >> 8;
    const histogram = new Uint32Array(256);
    for (let i = 0; i < data.length; i += 64) histogram[light(i)] += 1;
    const samples = Math.ceil(data.length / 64);
    const percentile = (ratio: number) => {
      let total = 0;
      for (let i = 0; i < histogram.length; i += 1) {
        total += histogram[i];
        if (total >= samples * ratio) return i;
      }
      return 255;
    };
    const black = percentile(0.01);
    const white = Math.max(black + 80, percentile(0.97));
    const factor = 255 / (white - black);
    for (let i = 0; i < data.length; i += 4) {
      const gray = (light(i) - black) * factor;
      data[i] = gray;
      data[i + 1] = gray;
      data[i + 2] = gray;
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  } finally { URL.revokeObjectURL(url); }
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

function assembleReading(fields: RecognizedDocumentFields, warning = ''): Reading {
  if (!warning && fields.kind === 'boleto' && (!fields.barcode || !fields.total || !fields.dueDate)) {
    warning = 'Confira a linha digitável, o valor e o vencimento no boleto original. Os dados sem confirmação ficaram em branco.';
  }
  return { fields, warning };
}

export async function readFinanceDocument(file: File, signal: AbortSignal, progress: DocumentProgress): Promise<Reading> {
  const kind = documentFileKind(file);
  if (!kind) throw new Error('Selecione JPEG, PNG, PDF ou XML de NF-e.');
  if (kind === 'xml') {
    progress('Lendo dados da nota fiscal', 40);
    const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    signal.throwIfAborted();
    return { fields: parseNFeXml(data), warning: '' };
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
  const scan = async (canvas: HTMLCanvasElement, label: string, start: number, range: number) => {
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
      await Promise.race([worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: '0', user_defined_dpi: '200' }), interrupted]);
    }
    progress(label, start + range / 3);
    signal.throwIfAborted();
    const result = await Promise.race([worker.recognize(canvas, { rotateAuto: true }, { text: true, blocks: true }), interrupted]);
    signal.throwIfAborted();
    progress(label, start + range);
    const runs = result.data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.flatMap(line =>
      line.words.filter(word => word.text.trim()).map(word => ({
        x: word.bbox.x0, y: word.bbox.y1, width: word.bbox.x1 - word.bbox.x0, height: word.bbox.y1 - word.bbox.y0, text: word.text,
      }))))) ?? [];
    return { text: runs.length ? documentLines(runs) : result.data.text, confidence: result.data.confidence };
  };
  try {
    if (kind === 'image') {
      progress('Preparando a imagem', 5);
      const image = await canvasFromPhoto(file, signal);
      try {
        const result = await scan(image, 'Reconhecendo o texto da imagem', 15, 75);
        const fields = interpretDocumentText(result.text);
        const barcode = shouldReadBarcode(fields) ? readPrintedBarcode(image, signal) : '';
        return assembleReading(barcode ? interpretDocumentText(result.text, [barcode]) : fields,
          result.confidence < 70 || result.text.trim().length < 30
            ? 'A leitura da imagem tem baixa confiança. Confira os dados com o original.' : '');
      } finally { image.width = 0; image.height = 0; }
    }
    progress('Abrindo PDF', 5);
    openedPdf = await openDocumentPdf(file, signal);
    const { pdf } = openedPdf;
    const pageLimit = Math.min(pdf.numPages, maxTextPages);
    const pages: string[] = [];
    const barcodes: string[] = [];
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
      let text = await readPdfPage(page, signal);
      let fields = interpretDocumentText(text);
      const needsOcr = text.replace(/\s/g, '').length < 45 || !(fields.total || fields.taxId || fields.accessKey || fields.barcode || fields.dueDate);
      if (needsOcr && ocrPages >= maxOcrPages) incomplete = true;
      const runOcr = needsOcr && ocrPages < maxOcrPages;
      if (runOcr || fields.kind === 'boleto' && shouldReadBarcode(fields)) {
        const canvas = document.createElement('canvas');
        try {
          await renderDocumentPdfPage(page, canvas, 2000, signal);
          if (runOcr) {
            ocrPages += 1;
            const recognized = await scan(canvas, 'Reconhecendo a ' + name.toLowerCase(), position, pass);
            if (recognized.text.trim().length > text.trim().length || interpretDocumentText(recognized.text).kind) {
              text = recognized.text;
              fields = interpretDocumentText(text);
            }
            if (recognized.confidence < 70) uncertain = true;
          }
          if (shouldReadBarcode(fields)) {
            const code = readPrintedBarcode(canvas, signal);
            if (code) barcodes.push(code);
          }
        } finally { canvas.width = 0; canvas.height = 0; }
      }
      pages.push(text);
      page.cleanup();
    }
    return assembleReading(interpretDocumentText(pages.join('\n'), barcodes), incomplete
      ? 'O reconhecimento cobre até 16 páginas, sendo até 4 digitalizadas. Confira as páginas restantes no original.'
      : uncertain ? 'Uma ou mais páginas tiveram leitura incerta. Confira os dados com o PDF original.' : '');
  } finally {
    stop();
    signal.removeEventListener('abort', abort);
    await openedPdf?.close();
  }
}
