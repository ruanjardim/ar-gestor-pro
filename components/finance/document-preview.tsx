'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { documentFileKind, openDocumentPdf, renderDocumentPdfPage } from '@/lib/finance-document-reader';

function PdfPreview({ file }: { file: File }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void openDocumentPdf(file, controller.signal).then(({ pdf }) => {
      if (!controller.signal.aborted) setPdf(pdf);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Não foi possível exibir este PDF no navegador.');
    });
    return () => controller.abort();
  }, [file]);
  useEffect(() => {
    if (!pdf || !canvas.current) return;
    const target = canvas.current;
    const controller = new AbortController();
    void pdf.getPage(page).then(value => renderDocumentPdfPage(value, target, 1250, controller.signal)).catch(() => {
      if (!controller.signal.aborted) setError('Não foi possível exibir esta página.');
    });
    return () => controller.abort();
  }, [pdf, page]);
  if (error) return <output className="finance-error">{error}</output>;
  return <>
    {pdf && pdf.numPages > 1 && <div className="finance-document-pages">
      <Button type="button" size="icon" variant="outline" aria-label="Página anterior" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft/></Button>
      <span aria-live="polite">{page} de {pdf.numPages}</span>
      <Button type="button" size="icon" variant="outline" aria-label="Próxima página" disabled={page >= pdf.numPages} onClick={() => setPage(page + 1)}><ChevronRight/></Button>
    </div>}
    {!pdf && <output className="finance-muted">Abrindo visualização do PDF…</output>}
    <canvas ref={canvas} aria-label={'Prévia do PDF, página ' + page} hidden={!pdf}>Prévia do documento PDF</canvas>
  </>;
}

function ImagePreview({ file }: { file: File }) {
  const img = useRef<HTMLImageElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (img.current) img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  if (error) return <output className="finance-error">Não foi possível exibir esta imagem.</output>;
  // A local object URL is revoked as soon as this preview is closed or replaced.
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={img} alt={'Prévia de ' + file.name} onError={() => setError(true)}/>;
}

function XmlPreview({ file }: { file: File }) {
  const [source, setSource] = useState('');
  useEffect(() => {
    let active = true;
    void file.slice(0, 18_000).text().then(value => {
      if (active) setSource(value + (file.size > 18_000 ? '\n…' : ''));
    }).catch(() => { if (active) setSource('Não foi possível ler este XML.'); });
    return () => { active = false; };
  }, [file]);
  return <pre aria-label="Trecho do XML original">{source || 'Abrindo XML…'}</pre>;
}

export function DocumentPreview({ file }: { file: File }) {
  const kind = documentFileKind(file);
  return <div className="finance-document-preview">
    {kind === 'pdf' ? <PdfPreview file={file}/> : kind === 'xml' ? <XmlPreview file={file}/> : <ImagePreview file={file}/>}
  </div>;
}
