import { estimateDocumentSkew } from './finance-document-skew.ts';

type Point = { x: number; y: number };
type Edge = (value: number) => number;

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const luminance = (pixels: Uint8ClampedArray, offset: number) =>
  (pixels[offset] * 54 + pixels[offset + 1] * 183 + pixels[offset + 2] * 19) >> 8;

export function newDocumentCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function pageEdge(count: number, span: number, measure: (along: number, across: number) => number, reverse: boolean): Edge | null {
  const hits: Point[] = [];
  for (let relative = 0.2; relative <= 0.8; relative += 0.035) {
    const along = Math.round(count * relative);
    const threshold = Math.round(span * 0.22);
    for (let across = 4; across <= threshold; across++) {
      const now = reverse ? span - 1 - across : across;
      const dir = reverse ? -1 : 1;
      const outside = measure(along, now - dir * 3);
      const inside = measure(along, now + dir * 4);
      if (inside < 136 || inside - outside < 34 || measure(along, now + dir * 7) < inside - 25) continue;
      hits.push({ x: along, y: now });
      break;
    }
  }
  if (hits.length < 7) return null;
  const slopes = hits.flatMap((first, i) => hits.slice(i + 1).filter(next => next.x - first.x >= count / 5)
    .map(next => (next.y - first.y) / (next.x - first.x)));
  if (!slopes.length) return null;
  const slope = median(slopes);
  const offset = median(hits.map(hit => hit.y - slope * hit.x));
  if (Math.abs(slope) > 0.45 || hits.filter(hit => Math.abs(hit.y - slope * hit.x - offset) < span * 0.025).length < 7) return null;
  return along => offset + slope * along;
}

function paperCorners(image: ImageData) {
  const { width, height, data } = image;
  const gray = (x: number, y: number) => luminance(data, (y * width + x) * 4);
  const left = pageEdge(height, width, (y, x) => gray(x, y), false);
  const right = pageEdge(height, width, (y, x) => gray(x, y), true);
  const top = pageEdge(width, height, gray, false);
  const bottom = pageEdge(width, height, gray, true);
  if (!left || !right || !top || width < 20 || height < 20) return null;
  const end: Edge = bottom ?? (() => height - 2);
  const cross = (side: Edge, bound: Edge) => {
    let x = side(bound(width / 2));
    for (let step = 0; step < 5; step++) x = side(bound(x));
    return { x: x / (width - 1), y: bound(x) / (height - 1) };
  };
  const corners = [cross(left, top), cross(right, top), cross(right, end), cross(left, end)] as const;
  const [a, b, c, d] = corners;
  return corners.every(({ x, y }) => x > -0.05 && x < 1.05 && y > -0.05 && y < 1.05)
    && Math.min(b.x - a.x, c.x - d.x, d.y - a.y, c.y - b.y) > 0.55 ? corners : null;
}

function projection([a, b, c, d]: readonly Point[]) {
  const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y;
  const determinant = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / determinant;
  const h = (dx1 * dy3 - dx3 * dy1) / determinant;
  return { ax: b.x * (1 + g) - a.x, bx: d.x * (1 + h) - a.x, cx: a.x,
    ay: b.y * (1 + g) - a.y, by: d.y * (1 + h) - a.y, cy: a.y, g, h };
}

export async function prepareDocumentPhoto(file: File, signal: AbortSignal, preserveEdges = false) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width < 2 || height < 2 || width * height > 25_000_000 || width > 8192 || height > 8192) {
      throw new Error('A imagem é grande demais. Use uma foto com até 25 megapixels.');
    }
    const factor = Math.min(1, 2600 / Math.max(width, height));
    const source = newDocumentCanvas(Math.round(width * factor), Math.round(height * factor));
    const sourceContext = source.getContext('2d', { willReadFrequently: true })!;
    sourceContext.fillStyle = '#fff';
    sourceContext.fillRect(0, 0, source.width, source.height);
    sourceContext.drawImage(image, 0, 0, source.width, source.height);
    const thumbScale = Math.min(1, 330 / Math.max(width, height));
    const thumb = newDocumentCanvas(Math.max(12, Math.round(width * thumbScale)), Math.max(12, Math.round(height * thumbScale)));
    const thumbContext = thumb.getContext('2d', { willReadFrequently: true })!;
    thumbContext.drawImage(source, 0, 0, thumb.width, thumb.height);
    const corners = paperCorners(thumbContext.getImageData(0, 0, thumb.width, thumb.height));
    thumb.width = 0;
    const scale = Math.min(2.5, 2440 / Math.max(width, height));
    const canvas = newDocumentCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    if (corners && !preserveEdges) {
      const map = projection(corners);
      const base = sourceContext.getImageData(0, 0, source.width, source.height).data;
      const output = context.createImageData(canvas.width, canvas.height);
      for (let y = 0; y < canvas.height; y++) {
        signal.throwIfAborted();
        const v = y / Math.max(1, canvas.height - 1);
        for (let x = 0; x < canvas.width; x++) {
          const u = x / Math.max(1, canvas.width - 1);
          const divisor = 1 + map.g * u + map.h * v;
          const sx = Math.max(0, Math.min(source.width - 1.01, (map.ax * u + map.bx * v + map.cx) * (source.width - 1) / divisor));
          const sy = Math.max(0, Math.min(source.height - 1.01, (map.ay * u + map.by * v + map.cy) * (source.height - 1) / divisor));
          const px = sx | 0, py = sy | 0, dx = sx - px, dy = sy - py;
          const at = (py * source.width + px) * 4;
          const after = at + source.width * 4;
          const first = luminance(base, at) * (1 - dx) + luminance(base, at + 4) * dx;
          const second = luminance(base, after) * (1 - dx) + luminance(base, after + 4) * dx;
          const target = (y * canvas.width + x) * 4;
          output.data.fill(first * (1 - dy) + second * dy, target, target + 3);
          output.data[target + 3] = 255;
        }
      }
      context.putImageData(output, 0, 0);
    } else context.drawImage(source, 0, 0, canvas.width, canvas.height);
    source.width = 0;
    enhanceDocumentContrast(canvas, preserveEdges ? 1.65 : 2.65);
    const aligned = straightenDocument(canvas, signal);
    if (aligned !== canvas) { canvas.width = 0; canvas.height = 0; }
    return aligned;
  } finally { URL.revokeObjectURL(url); }
}

function straightenDocument(canvas: HTMLCanvasElement, signal: AbortSignal) {
  signal.throwIfAborted();
  const scale = Math.min(1, 760 / Math.max(canvas.width, canvas.height));
  const sample = newDocumentCanvas(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
  const sampleContext = sample.getContext('2d', { willReadFrequently: true })!;
  sampleContext.drawImage(canvas, 0, 0, sample.width, sample.height);
  const angle = estimateDocumentSkew(sampleContext.getImageData(0, 0, sample.width, sample.height).data, sample.width, sample.height);
  sample.width = 0; sample.height = 0;
  if (!angle) return canvas;
  const radians = -angle * Math.PI / 180;
  const width = Math.ceil(canvas.width * Math.abs(Math.cos(radians)) + canvas.height * Math.abs(Math.sin(radians)));
  const height = Math.ceil(canvas.height * Math.abs(Math.cos(radians)) + canvas.width * Math.abs(Math.sin(radians)));
  const aligned = newDocumentCanvas(width, height);
  const context = aligned.getContext('2d')!;
  context.fillStyle = '#fff'; context.fillRect(0, 0, width, height);
  context.translate(width / 2, height / 2); context.rotate(radians);
  context.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return aligned;
}

export function withoutDocumentRules(canvas: HTMLCanvasElement) {
  const { width, height } = canvas;
  const copy = newDocumentCanvas(width, height);
  const ctx = copy.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(canvas, 0, 0);
  const image = ctx.getImageData(0, 0, width, height);
  const dark = new Uint8Array(width * height);
  for (let index = 0; index < dark.length; index++) dark[index] = image.data[index * 4] < 115 ? 1 : 0;
  for (const horizontal of [true, false]) {
    const major = horizontal ? width : height;
    const minor = horizontal ? height : width;
    const limit = Math.max(36, Math.round(major * (horizontal ? 0.043 : 0.02)));
    for (let line = 0; line < minor; line++) {
      const base = line * (horizontal ? width : 1);
      const step = horizontal ? 1 : width;
      let start = -1;
      for (let index = 0; index <= major; index++) {
        if (index < major && dark[base + index * step]) {
          if (start < 0) start = index;
        } else if (start >= 0) {
          if (index - start >= limit) for (let at = start; at < index; at++) {
            const pixel = (base + at * step) * 4;
            image.data.fill(255, pixel, pixel + 3);
          }
          start = -1;
        }
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  return copy;
}

function enhanceDocumentContrast(canvas: HTMLCanvasElement, gain = 2.65) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  const columns = 12, rows = 16;
  const whites: number[] = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const histogram = new Uint32Array(256);
    let count = 0;
    for (let y = Math.floor(row * height / rows); y < (row + 1) * height / rows; y += 3) {
      for (let x = Math.floor(column * width / columns); x < (column + 1) * width / columns; x += 3) {
        histogram[luminance(data, (y * width + x) * 4)]++;
        count++;
      }
    }
    let white = 255;
    for (let sum = 0; white > 80; white--) { sum += histogram[white]; if (sum >= count * 0.18) break; }
    whites.push(white);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const gx = Math.max(0, Math.min(columns - 1.0001, (x + 0.5) * columns / width - 0.5));
    const gy = Math.max(0, Math.min(rows - 1.0001, (y + 0.5) * rows / height - 0.5));
    const left = gx | 0, top = gy | 0, dx = gx - left, dy = gy - top;
    const upper = whites[top * columns + left] * (1 - dx) + whites[top * columns + left + 1] * dx;
    const lower = whites[(top + 1) * columns + left] * (1 - dx) + whites[(top + 1) * columns + left + 1] * dx;
    const white = upper * (1 - dy) + lower * dy;
    const at = (y * width + x) * 4;
    const light = Math.max(0, Math.min(255, 255 - (white - luminance(data, at)) * gain));
    data[at] = data[at + 1] = data[at + 2] = light;
  }
  context.putImageData(image, 0, 0);
}
