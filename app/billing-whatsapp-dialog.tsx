'use client';

import { MessageCircle } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { formatBrazilianPhone } from '@/lib/phone';

export type BillingWhatsAppDraft = { clientId: number; clientName: string; phone: string; message: string; confirmationId: string };

export function BillingWhatsAppDialog({ draft, onClose, onConfirmed }: {
  draft: BillingWhatsAppDraft;
  onClose: () => void;
  onConfirmed: () => void;
}) {
  const messageId = useId();
  const [message, setMessage] = useState(draft.message);
  const [openedMessage, setOpenedMessage] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  const confirm = async () => {
    setWorking(true);
    setError('');
    try {
      const response = await fetch('/api/whatsapp', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'confirmAssisted', clientId: draft.clientId, phone: draft.phone,
          message: openedMessage, confirmationId: draft.confirmationId }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || 'Não foi possível confirmar o envio.');
      onConfirmed();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível confirmar o envio.');
    } finally { setWorking(false); }
  };

  return <Dialog open onOpenChange={open => { if (!open && !working) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Preparar cobrança pelo WhatsApp</DialogTitle>
        <DialogDescription>{draft.clientName} · {formatBrazilianPhone(draft.phone)}</DialogDescription>
      </DialogHeader>
      <div className="stack-form">
        <label htmlFor={messageId}>Mensagem</label>
        <Textarea id={messageId} rows={7} value={message} maxLength={5000} onChange={event => setMessage(event.target.value)} />
      </div>
      {openedMessage && <output className="block">O link do WhatsApp foi aberto. Registre a confirmação aqui após enviar a mensagem.</output>}
      {error && <p role="alert">{error}</p>}
      <div className="section-toolbar">
        {message.trim() && <a className={buttonVariants()} href={`https://wa.me/${draft.phone}?text=${encodeURIComponent(message.trim())}`}
          target="_blank" rel="noopener noreferrer" onClick={() => setOpenedMessage(message.trim())}>
          <MessageCircle />Abrir WhatsApp
        </a>}
        <Button variant="outline" disabled={working || !openedMessage} onClick={() => void confirm()}>
          {working ? 'Registrando…' : 'Confirmar envio manual'}
        </Button>
      </div>
    </DialogContent>
  </Dialog>;
}
