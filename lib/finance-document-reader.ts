import type { PDFPageProxy } from 'pdfjs-dist';
import type { Worker } from 'tesseract.js';
import { interpretDocumentText, parseNFeXml, type DocumentFields } from '@/lib/finance-document-fields';

const assets = '/document-tools/v1/';
const maxTextPages = 16;
const maxOcrPages = 4;
export const documentAccept = '.jpg,.jpeg,.png,.pdf,.xml,image/jpeg,image/png,application/pdf,application/xml';
export type DocumentProgress = (label: string, percent?: number) => void;
type Reading = { fields: DocumentFields; warning: string };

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
  let text = '';
  let previousY: number | undefined;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return text;
      for (const item of value.items) {
        if (!('str' in item)) continue;
        const y = item.transform[5];
        if (previousY !== undefined && Math.abs(y - previousY) > 4) text += '\n';
        text += item.str + (item.hasEOL ? '\n' : ' ');
        previousY = item.hasEOL ? undefined : y;
        if (text.length >= 40_000) { cancel(); return text; }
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
    try {
      const result = await Promise.race([worker.recognize(canvas, { rotateAuto: true }), interrupted]);
      signal.throwIfAborted();
      progress(label, start + range);
      return result.data;
    } finally { canvas.width = 0; canvas.height = 0; }
  };
  try {
    if (kind === 'image') {
      progress('Preparando a imagem', 5);
      const image = await canvasFromPhoto(file, signal);
      const result = await scan(image, 'Reconhecendo o texto da imagem', 15, 80);
      return { fields: interpretDocumentText(result.text), warning: result.confidence < 70 || result.text.trim().length < 30
        ? 'A leitura da imagem tem baixa confiança. Confira todos os dados ou preencha manualmente.' : '' };
    }
    progress('Abrindo PDF', 5);
    openedPdf = await openDocumentPdf(file, signal);
    const { pdf } = openedPdf;
    const pageLimit = Math.min(pdf.numPages, maxTextPages);
    const pages: string[] = [];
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
      const text = await readPdfPage(page, signal);
      if (text.replace(/\s/g, '').length >= 45) pages.push(text);
      else if (ocrPages < maxOcrPages) {
        ocrPages += 1;
        const canvas = document.createElement('canvas');
        await renderDocumentPdfPage(page, canvas, 2000, signal);
        const recognized = await scan(canvas, 'Reconhecendo a ' + name.toLowerCase(), position, pass);
        pages.push(recognized.text.trim().length > text.trim().length ? recognized.text : text);
        if (recognized.confidence < 70) uncertain = true;
      } else {
        pages.push(text);
        incomplete = true;
      }
      page.cleanup();
    }
    return { fields: interpretDocumentText(pages.join('\n')), warning: incomplete
      ? 'O reconhecimento cobre até 16 páginas, sendo até 4 digitalizadas. Confira as páginas restantes no original.'
      : uncertain ? 'Uma ou mais páginas tiveram leitura incerta. Confira os dados com o PDF original.' : '' };
  } finally {
    stop();
    signal.removeEventListener('abort', abort);
    await openedPdf?.close();
  }
}
