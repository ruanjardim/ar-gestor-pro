import { EfiPixError } from '@/lib/efi-pix-bank';

export async function readEfiBody(request: Request, limit: number) {
  if (Number(request.headers.get('content-length')) > limit) throw new EfiPixError('Solicitação muito grande.', 413);
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new EfiPixError('Solicitação muito grande.', 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

export function efiFormId(value: unknown) {
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d{1,10}$/.test(String(value))
    || Number(value) <= 0 || Number(value) > 2_147_483_647) {
    throw new EfiPixError('Identificador inválido.');
  }
  return Number(value);
}
