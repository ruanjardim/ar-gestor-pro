type BoletoCode = {
  barcode: string;
  digitableLine: string;
  total: string;
  dueDates: string[];
};

function modulo10(digits: string) {
  const sum = digits.split('').reverse().reduce((total, digit, index) => {
    const product = Number(digit) * (index % 2 ? 1 : 2);
    return total + (product > 9 ? product - 9 : product);
  }, 0);
  return (10 - sum % 10) % 10;
}

function modulo11(digits: string) {
  return digits.split('').reverse().reduce((total, digit, index) => total + Number(digit) * (2 + index % 8), 0) % 11;
}

function bankDigit(digits: string) {
  const digit = 11 - modulo11(digits);
  return digit > 9 ? 1 : digit;
}

function collectionDigit(identifier: string) {
  if (identifier === '6' || identifier === '7') return modulo10;
  return (digits: string) => {
    const rest = modulo11(digits);
    return rest < 2 ? 0 : 11 - rest;
  };
}

function hasDigit(field: string, verifier: (digits: string) => number) {
  return Number(field.at(-1)) === verifier(field.slice(0, -1));
}

function amount(digits: string) {
  return Number(digits) ? String(Number(digits.slice(0, -2))) + ',' + digits.slice(-2) : '';
}

function dateAfter(start: string, days: number) {
  return new Date(Date.parse(start + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

export function parseBoletoCode(input: string): BoletoCode | null {
  let digits = input.replace(/[\s.-]/g, '');
  if (!/^(?:\d{44}|\d{47}|\d{48})$/.test(digits)) return null;
  if (digits.length === 47) {
    const first = digits.slice(0, 10);
    const second = digits.slice(10, 21);
    const third = digits.slice(21, 32);
    if (![first, second, third].every(part => hasDigit(part, modulo10))) return null;
    digits = first.slice(0, 4) + digits.slice(32) + first.slice(4, -1) + second.slice(0, -1) + third.slice(0, -1);
    return bankCode(digits);
  }
  if (digits.length === 48) {
    if (!/^8[1-79][6789]/.test(digits)) return null;
    const groups = digits.match(/.{12}/g)!;
    const verify = collectionDigit(digits[2]);
    if (!groups.every(part => hasDigit(part, verify))) return null;
    return collectionCode(groups.map(part => part.slice(0, -1)).join(''));
  }
  return (/^8[1-79][6789]/.test(digits) ? collectionCode(digits) : null) ?? bankCode(digits);
}

function bankCode(barcode: string): BoletoCode | null {
  if (!/^\d{3}9\d{40}$/.test(barcode) || barcode.startsWith('000') ||
    bankDigit(barcode.slice(0, 4) + barcode.slice(5)) !== Number(barcode[4])) return null;
  const first = barcode.slice(0, 4) + barcode.slice(19, 24);
  const second = barcode.slice(24, 34);
  const third = barcode.slice(34);
  const digitableLine = [first, second, third].map(part => part + modulo10(part)).join('') + barcode.slice(4, 19);
  const factor = Number(barcode.slice(5, 9));
  const dueDates = factor >= 1000 ? [dateAfter('1997-10-07', factor), dateAfter('2025-02-22', factor - 1000)] : [];
  return { barcode, digitableLine, total: amount(barcode.slice(9, 19)), dueDates };
}

function collectionCode(barcode: string): BoletoCode | null {
  if (!/^8[1-79][6789]\d{41}$/.test(barcode)) return null;
  const verify = collectionDigit(barcode[2]);
  if (verify(barcode.slice(0, 3) + barcode.slice(4)) !== Number(barcode[3])) return null;
  const digitableLine = barcode.match(/.{11}/g)!.map(part => part + verify(part)).join('');
  return { barcode, digitableLine, total: ['6', '8'].includes(barcode[2]) ? amount(barcode.slice(4, 15)) : '', dueDates: [] };
}

export function findBoletoCodes(text: string, opticalCodes: string[] = []) {
  const codes = new Map<string, BoletoCode>();
  // Long digit groups only. Field and general check digits reject unrelated account and document numbers.
  const candidates = text.match(/(?<!\d)\d(?:[ .\t-]*\d){43,47}(?![ .\t-]*\d)/g) ?? [];
  for (const candidate of [...opticalCodes, ...candidates]) {
    const code = parseBoletoCode(candidate);
    if (code) codes.set(code.barcode, code);
  }
  return [...codes.values()];
}

// Interleaved 2 of 5 uses two wide elements in each digit. Bars encode the
// first digit of each pair and the spaces between them encode the second.
const itfDigits = ['23', '04', '14', '01', '24', '02', '12', '34', '03', '13'];
const itfPayloadRuns = 22 * 10;

function digitFromRuns(widths: number[]) {
  const sorted = widths.map((width, index) => ({ width, index })).sort((a, b) => a.width - b.width);
  if (sorted[3].width < sorted[2].width * 1.35 || sorted[4].width > sorted[3].width * 1.8) return '';
  const pattern = [sorted[3].index, sorted[4].index].sort((a, b) => a - b).join('');
  const digit = itfDigits.indexOf(pattern);
  return digit < 0 ? '' : String(digit);
}

function barcodeFromRuns(runs: number[]) {
  for (let start = 1; start + itfPayloadRuns + 7 < runs.length; start += 2) {
    const guard = runs.slice(start, start + 4).sort((a, b) => a - b);
    const narrow = (guard[1] + guard[2]) / 2;
    const end = start + 4 + itfPayloadRuns;
    if (runs[start - 1] < narrow * 8 || runs[end + 3] < narrow * 8 || guard[3] > narrow * 1.8 ||
      runs[end] < Math.max(runs[end + 1], runs[end + 2]) * 1.5 ||
      Math.max(runs[end + 1], runs[end + 2]) > narrow * 1.8) continue;
    let digits = '';
    for (let offset = start + 4; offset < end; offset += 10) {
      const pair = runs.slice(offset, offset + 10);
      const first = digitFromRuns(pair.filter((_, index) => index % 2 === 0));
      const second = digitFromRuns(pair.filter((_, index) => index % 2 === 1));
      if (!first || !second) break;
      digits += first + second;
    }
    if (digits.length === 44 && parseBoletoCode(digits)) return digits;
  }
  return '';
}

export function readItfBoleto(pixels: Uint8ClampedArray, width: number, height: number) {
  const codes = new Set<string>();
  const step = Math.max(1, Math.floor(height / 140));
  for (const threshold of [120, 155, 185]) {
    for (let y = Math.floor(step / 2); y < height; y += step) {
      const runs: number[] = [];
      let dark = false;
      let from = 0;
      for (let x = 0; x < width; x += 1) {
        const index = (y * width + x) * 4;
        const next = (pixels[index] * 54 + pixels[index + 1] * 183 + pixels[index + 2] * 19) < threshold * 256;
        if (next === dark) continue;
        runs.push(x - from);
        from = x;
        dark = next;
      }
      runs.push(width - from);
      if (runs.length < itfPayloadRuns + 9) continue;
      const code = barcodeFromRuns(runs) || barcodeFromRuns(runs.reverse());
      if (code) codes.add(code);
      if (codes.size > 1) return '';
    }
  }
  return [...codes][0] ?? '';
}
