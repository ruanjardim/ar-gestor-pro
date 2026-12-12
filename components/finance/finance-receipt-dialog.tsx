'use client';

import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Download, Replace, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DocumentPreview } from '@/components/finance/document-preview';
import { FinanceField } from '@/components/finance/finance-ui';
import { documentKinds, type StoredFinanceDocument } from '@/lib/finance-document-fields';

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

export default function FinanceReceiptDialog({ id, onClose, onReplace, onDeleted }: {
  id: number; onClose: () => void; onReplace: (file: StoredFinanceDocument) => void; onDeleted: () => void;
}) {
  const [receipt, setReceipt] = useState<StoredFinanceDocument | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef({ reason: '', id: '' });
  const saving = useRef(false);
  const metadataUrl = '/api/finance/documents?receipt=' + id;
  const downloadUrl = '/api/finance/enterprise?receipt=' + id;
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: 'no-store' as const };
    void Promise.all([fetch(metadataUrl, options), fetch(downloadUrl, options)]).then(async ([metadata, source]) => {
      const document = await metadata.json() as StoredFinanceDocument & { error?: string };
      if (!metadata.ok) throw new Error(document.error || 'Não foi possível consultar o comprovante.');
      if (!source.ok) throw new Error('Não foi possível abrir o arquivo original.');
      const blob = await source.blob();
      if (controller.signal.aborted) return;
      setReceipt(document);
      setFile(new File([blob], document.name, { type: document.mime }));
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Não foi possível abrir o comprovante.');
    });
    return () => controller.abort();
  }, [downloadUrl, metadataUrl]);

  async function remove(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || !receipt?.canDelete || !reason.trim()) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      if (request.current.reason !== reason.trim()) request.current = { reason: reason.trim(), id: crypto.randomUUID() };
      const response = await fetch(metadataUrl, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, reason: request.current.reason, requestId: request.current.id }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || 'Não foi possível excluir o comprovante.');
      onDeleted();
    } catch (failure) {
      setError(failure instanceof TypeError ? 'Confira a conexão e tente novamente.' : failure instanceof Error ? failure.message : 'Não foi possível excluir o comprovante.');
    } finally { saving.current = false; setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !saving.current) onClose(); }}>
    <DialogContent className="app-dialog enterprise-finance-dialog" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>Comprovante do lançamento</DialogTitle>
        <DialogDescription>{receipt?.name ?? 'Arquivo privado do Financeiro'}</DialogDescription>
      </DialogHeader>
      {error && <p className="finance-error" role="alert">{error}</p>}
      {!receipt && !error && <output>Carregando comprovante…</output>}
      {receipt && file && <>
        {receipt.addedAt && <p className="finance-muted">Incluído em {dateTime.format(new Date(receipt.addedAt))}{receipt.addedBy ? ' por ' + receipt.addedBy : ''}
          {receipt.updatedAt && receipt.updatedAt !== receipt.addedAt ? ' · Substituído em ' + dateTime.format(new Date(receipt.updatedAt)) + (receipt.updatedBy ? ' por ' + receipt.updatedBy : '') : ''}</p>}
        {receipt.fields?.kind && <p className="finance-muted">{documentKinds[receipt.fields.kind]}</p>}
        {!deleting && <>
          <DocumentPreview file={file}/>
          <div className="enterprise-finance-actions">
            <a className="finance-document-download" href={downloadUrl} download={receipt.name}><Download size={15}/>Baixar original</a>
            <Button type="button" variant="outline" onClick={() => onReplace(receipt)}><Replace/>Substituir arquivo</Button>
            {receipt.canDelete && <Button type="button" variant="ghost" onClick={() => setDeleting(true)}><Trash2/>Excluir comprovante</Button>}
          </div>
        </>}
        {deleting && <form onSubmit={remove}>
          <p>Confirme a exclusão definitiva deste arquivo do lançamento #{receipt.transactionId}.</p>
          <FinanceField label="Motivo da exclusão"><Textarea value={reason} onChange={event => setReason(event.target.value)} required maxLength={220} disabled={busy}/></FinanceField>
          <div className="enterprise-finance-actions">
            <Button type="button" variant="outline" onClick={() => setDeleting(false)} disabled={busy}>Voltar</Button>
            <Button type="submit" variant="destructive" disabled={busy}>{busy ? 'Excluindo…' : 'Confirmar exclusão'}</Button>
          </div>
        </form>}
      </>}
    </DialogContent>
  </Dialog>;
}
