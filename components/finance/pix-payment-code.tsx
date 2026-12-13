'use client';

import { Copy } from 'lucide-react';
import Image from 'next/image';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

export function CopyPixValue({ value, children }: { value: string; children: string }) {
  const [message, setMessage] = useState('');
  return <div className="efi-copy">
    <Button type="button" variant="outline" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setMessage('Copiado.'); }
      catch { setMessage('Selecione o texto e copie manualmente.'); }
    }}><Copy aria-hidden="true"/>{children}</Button>
    {message && <output>{message}</output>}
  </div>;
}

export function PixPaymentCode({ code, image }: { code: string; image: string }) {
  return <div className="efi-payment-code">
    <Image unoptimized alt="QR Code Pix emitido pela Efí" src={image} width={200} height={200}/>
    <label>Pix Copia e Cola<textarea rows={3} value={code} readOnly onFocus={event => event.currentTarget.select()}/></label>
    <CopyPixValue value={code}>Copiar código Pix</CopyPixValue>
  </div>;
}
