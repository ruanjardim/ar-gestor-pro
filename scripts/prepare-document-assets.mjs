import { cp, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { documentAssetPath } from '../lib/finance-document-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dest = resolve(root, 'public' + documentAssetPath);
const assets = [
  ['tesseract.js/dist/worker.min.js', 'ocr/worker.min.js'],
  ['@tesseract.js-data/por/4.0.0_best_int/por.traineddata.gz', 'ocr/por.traineddata.gz'],
  ...['lstm', 'simd-lstm', 'relaxedsimd-lstm'].flatMap(core => ['wasm', 'wasm.js'].map(ext => {
    const name = 'tesseract-core-' + core + '.' + ext;
    return ['tesseract.js-core/' + name, 'ocr/' + name];
  })),
  ['pdfjs-dist/legacy/build/pdf.min.mjs', 'pdf/pdf.module.js'],
  ['pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'pdf/pdf.worker.module.js'],
  ...['cmaps', 'standard_fonts', 'iccs', 'wasm', 'LICENSE'].map(name => ['pdfjs-dist/' + name, 'pdf/' + name]),
  ['tesseract.js/LICENSE.md', 'ocr/LICENSE-tesseract.md'],
  ['tesseract.js-core/LICENSE', 'ocr/LICENSE-core'],
  ['@tesseract.js-data/por/README.md', 'ocr/README-language.md'],
];
await Promise.all(assets.map(async ([source, name]) => {
  const target = resolve(dest, name);
  await mkdir(dirname(target), { recursive: true });
  await cp(resolve(root, 'node_modules', source), target, { recursive: true });
}));
console.log('[documentos] Bibliotecas de reconhecimento preparadas para uso local.');
