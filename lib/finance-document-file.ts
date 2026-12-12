import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { FinanceError } from '@/lib/finance-actions';
import { maxDocumentBytes, parseNFeXml, type DocumentMime } from '@/lib/finance-document-fields';

const formats: Record<string, DocumentMime> = {
  pdf: 'application/pdf', xml: 'application/xml', png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg',
};

export type DocumentUpload = Awaited<ReturnType<typeof verifyDocumentFile>>;

function imageSize(width: number, height: number) {
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 25_000_000;
}

function validPng(buffer: Buffer) {
  if (buffer.length < 57 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      || buffer.readUInt32BE(8) !== 13 || buffer.toString('ascii', 12, 16) !== 'IHDR'
      || !imageSize(buffer.readUInt32BE(16), buffer.readUInt32BE(20))) return false;
  let hasPixels = false;
  for (let index = 8; index + 12 <= buffer.length;) {
    const end = index + buffer.readUInt32BE(index) + 12;
    if (end > buffer.length || crc32(buffer.subarray(index + 4, end - 4)) !== buffer.readUInt32BE(end - 4)) return false;
    const kind = buffer.toString('ascii', index + 4, index + 8);
    if (kind === 'IEND') return hasPixels && end === buffer.length && end === index + 12;
    if (kind === 'IDAT') hasPixels = true;
    index = end;
  }
  return false;
}

function validJpeg(buffer: Buffer) {
  if (buffer.length < 16 || buffer.readUInt16BE(0) !== 0xffd8 || buffer.readUInt16BE(buffer.length - 2) !== 0xffd9) return false;
  let hasDimensions = false;
  for (let index = 2; index + 4 < buffer.length;) {
    if (buffer[index++] !== 0xff) return false;
    while (buffer[index] === 0xff) index += 1;
    const marker = buffer[index++];
    if (index + 2 > buffer.length) return false;
    const length = buffer.readUInt16BE(index);
    if (length < 2 || index + length > buffer.length) return false;
    if (marker === 0xda) return hasDimensions && index + length < buffer.length - 2;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 8 || !imageSize(buffer.readUInt16BE(index + 5), buffer.readUInt16BE(index + 3))) return false;
      hasDimensions = true;
    }
    index += length;
  }
  return false;
}

export async function verifyDocumentFile(file: File) {
  if (file.size < 1 || file.size > maxDocumentBytes) throw new FinanceError('Envie um arquivo de até 6 MB.', 413);
  const name = file.name.split(/[\\/]/).at(-1)?.replace(/\p{Cc}/gu, '').trim() ?? '';
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mime = Object.hasOwn(formats, ext) ? formats[ext] : undefined;
  if (!mime || name.length > 191) throw new FinanceError('Use PDF, XML de NF-e, JPEG ou PNG com um nome de até 191 caracteres.');
  const bytes = Buffer.from(await file.arrayBuffer());
  if (mime === 'application/xml') {
    try { parseNFeXml(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new FinanceError('Envie um XML válido de NF-e ou NFC-e em UTF-8, sem declarações externas.'); }
  } else {
    const valid = mime === 'application/pdf'
      ? /^%PDF-\d\.\d(?:\r\n|\n|\r)/.test(bytes.toString('ascii', 0, 12))
        && /startxref\s+\d+\s+%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))
      : mime === 'image/png' ? validPng(bytes) : validJpeg(bytes);
    if (!valid) throw new FinanceError('O conteúdo está inválido ou não corresponde ao formato do arquivo.');
  }
  return { name, mime, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}
