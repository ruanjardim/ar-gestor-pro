'use client';

import { useEffect, useId, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { Camera, CodeXml, FileText, ImagePlus, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { DocumentPreview } from '@/components/finance/document-preview';
import { AccountOptions } from '@/components/finance/finance-dialog';
import { centsMoney, dateLabel, FinanceField } from '@/components/finance/finance-ui';
import { documentKinds, documentModes, documentPaymentProofMessage, documentPixRecordedMessage, documentTaxId,
  emptyDocumentFields, isDocumentCashOperation, maxDocumentBytes, needsDocumentPaymentProof,
  type DocumentFields, type DocumentInspection, type DocumentInstallment, type DocumentMatch, type DocumentMode, type StoredFinanceDocument } from '@/lib/finance-document-fields';
import { parseBoletoCode } from '@/lib/finance-document-boleto';
import { documentAccept, documentFileKind, fingerprintDocument, readFinanceDocument } from '@/lib/finance-document-reader';
import { cashDate, financeSources, financialTypes, ledgerCents, readCents, suggestedCategories,
  type FinanceSnapshot, type FinanceTitle } from '@/lib/enterprise-finance';
import { paymentMethods } from '@/lib/subscription-billing';
import { emptyFiscalDocument, type ReadingConfidence } from '@/lib/finance-fiscal-fields';
import { fiscalArithmetic } from '@/lib/finance-fiscal-arithmetic';
import type { getFiscalDocument } from '@/lib/finance-fiscal-catalog';
import { FiscalEditor, FieldConfidence } from '@/components/finance/fiscal-editor';

export type FinanceScanSeed = {
  mode?: DocumentMode;
  targetId?: number;
  fields?: Partial<DocumentFields>;
  options?: Partial<ScanOptions>;
  replace?: StoredFinanceDocument;
  fiscalDocument?: Awaited<ReturnType<typeof getFiscalDocument>>;
};

type ScanOptions = { categoryId: string; category: string; costCenterId: string; supplierId: string; accountId: string; clientId: string; competenceDate: string };
const noOptions: ScanOptions = { categoryId: '', category: '', costCenterId: '', supplierId: '', accountId: '', clientId: '', competenceDate: '' };
const fieldLabels = [
  ['party', 'Fornecedor ou beneficiário', 150], ['taxId', 'CPF ou CNPJ', 22], ['issueDate', 'Data de emissão', 10],
  ['movementDate', 'Data da movimentação', 10], ['dueDate', 'Vencimento', 10], ['total', 'Valor total (R$)', 24],
  ['discount', 'Desconto (R$)', 24], ['interest', 'Juros (R$)', 24], ['penalty', 'Multa (R$)', 24],
  ['description', 'Descrição do lançamento', 240], ['number', 'Número do documento', 40],
  ['accessKey', 'Chave de acesso da nota fiscal', 60], ['pixId', 'Identificador PIX', 64], ['method', 'Forma de pagamento', 45],
] as const;
const amounts = ['total', 'discount', 'interest', 'penalty'];

export default function FinanceDocumentDialog({ seed, data, titles, open, onClose, onSaved, onInspect }: {
  seed: FinanceScanSeed; data: FinanceSnapshot; titles: FinanceTitle[]; open: boolean;
  onClose: () => void; onSaved: (mode: DocumentMode | 'edit') => void; onInspect: (id: number) => void;
}) {
  const stored = seed.fiscalDocument;
  const [file, setFile] = useState<File | null>(null);
  const [sha256, setSha256] = useState('');
  const [fileKey, setFileKey] = useState(0);
  const [fields, setFields] = useState<DocumentFields>({ ...emptyDocumentFields, ...seed.replace?.fields, ...seed.fields, ...stored?.fields });
  const [installments, setInstallments] = useState(stored?.installments ?? seed.replace?.installments ?? []);
  const [fiscal, setFiscal] = useState(stored?.fiscal ?? seed.replace?.fiscal ?? emptyFiscalDocument);
  const [confidence, setConfidence] = useState<ReadingConfidence>({});
  const [originalKind, setOriginalKind] = useState<DocumentFields['kind']>(stored?.fields.kind ?? '');
  const [allParts, setAllParts] = useState(false);
  const [proof, setProof] = useState<File | null>(null);
  const [proofConfirmed, setProofConfirmed] = useState(false);
  const [proofType, setProofType] = useState('');
  const [proofPixId, setProofPixId] = useState('');
  const [flagged, setFlagged] = useState(false);
  const [mode, setMode] = useState<DocumentMode | 'edit' | ''>(stored ? stored.status === 'linked' ? 'edit' : stored.status === 'archived' ? 'archive' : 'pending' : seed.mode ?? '');
  const [targetId, setTargetId] = useState(String(seed.targetId ?? seed.replace?.transactionId ?? ''));
  const [options, setOptions] = useState<ScanOptions>({ ...noOptions, ...seed.options, ...(stored ? {
    categoryId: String(stored.categoryId ?? ''), costCenterId: String(stored.costCenterId ?? ''), clientId: String(stored.clientId ?? ''),
  } : {}) });
  const [processing, setProcessing] = useState<{ label: string; percent?: number } | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [matches, setMatches] = useState<DocumentMatch[]>([]);
  const [suggestions, setSuggestions] = useState<DocumentInspection['suggestions'] | null>(null);
  const [duplicateReason, setDuplicateReason] = useState('');
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const [createSupplier, setCreateSupplier] = useState(false);
  const task = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const request = useRef({ fingerprint: '', id: '' });
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const categoryOptions = useId();
  const titleOptions = useMemo(() => titles.filter(title =>
    title.openCents > 0 && title.entry && !title.entry.protected && !title.entry.covered), [titles]);
  const replaced = seed.replace;
  const creating = mode === 'schedule' || mode === 'postMovement';
  const onlyDocument = ['pending', 'archive', 'edit'].includes(mode);
  const fiscalType = ['invoice', 'service', 'coupon'].includes(fields.kind);
  const movingMoney = isDocumentCashOperation(mode === 'edit' ? '' : mode);
  const archivedAccountSelected = data.accounts.some(account => account.archivedAt && String(account.id) === options.accountId);
  const needsProof = Boolean(fields.barcode) || needsDocumentPaymentProof(fields.kind, Boolean(file && documentFileKind(file) === 'xml'))
    || needsDocumentPaymentProof(originalKind);
  const recordedPix = matches.find(match => match.recordedPix);
  const blockedOperation = (movingMoney && needsProof && (!proof || !proofConfirmed || !proofType))
    || Boolean(recordedPix && !onlyDocument && ((mode !== 'link' && mode !== 'linkPayment') || Number(targetId) !== recordedPix.id));
  const target = data.entries.find(entry => entry.id === Number(targetId));
  const title = mode === 'settle' ? titleOptions.find(item => item.entry?.id === target?.id) : undefined;
  const license = title?.entry?.source === financeSources.appLicense;
  const categories = data.classifications.filter(item => item.kind === 'category' && (!fields.direction || item.financialType === fields.direction));
  const suppliers = data.classifications.filter(item => item.kind === 'supplier');
  const centers = data.classifications.filter(item => item.kind === 'cost_center');
  const conflicts = matches.filter(match => match.id !== Number(targetId) || (mode === 'settle' && ![
    'Mesmo valor e data', 'Mesmo valor, data e fornecedor ou cliente',
  ].includes(match.reason)));

  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    if (!stored) return;
    const controller = new AbortController();
    void fetch('/api/finance/documents?fiscal=' + stored.id + '&original=1', { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('O original não está disponível.');
      const original = new File([await response.blob()], stored.name, { type: stored.mime });
      const hash = await fingerprintDocument(original);
      if (!controller.signal.aborted) { setFile(original); setSha256(hash); }
    }).catch(() => { if (!controller.signal.aborted) setError('Não foi possível abrir o documento original.'); });
    return () => controller.abort();
  }, [stored]);

  function configure(name: keyof ScanOptions, value: string) {
    setOptions(previous => ({ ...previous, [name]: value }));
    setCashConfirmed(false);
  }

  function update<K extends keyof DocumentFields>(name: K, value: DocumentFields[K]) {
    setFields(previous => ({ ...previous, [name]: value }));
    if (confidence[name] != null) setConfidence(previous => ({ ...previous, [name]: -1 }));
    if (name === 'direction') setOptions(previous => ({ ...previous, categoryId: '', supplierId: '', clientId: '' }));
    if (name === 'taxId' || name === 'party' || name === 'direction') { setSuggestions(null); setCreateSupplier(false); }
    if (name === 'pixId') setMatches([]);
    setCashConfirmed(false);
    setError('');
    setDuplicateReason('');
  }

  function chooseMode(value: DocumentMode, selected = '') {
    setMode(value);
    setTargetId(value === 'link' || value === 'settle' || value === 'linkPayment' ? selected : '');
    setAllParts(false);
    setCashConfirmed(false);
    setDuplicateReason('');
    setError('');
  }

  function updateBoletoCode(field: 'barcode' | 'digitableLine', value: string) {
    const code = parseBoletoCode(value);
    setFields(previous => ({ ...previous, barcode: code?.barcode ?? '', digitableLine: code?.digitableLine ?? '',
      [field]: code?.[field] ?? value }));
    setCashConfirmed(false);
    setMatches([]);
    setDuplicateReason('');
    setError('');
  }

  function chooseInstallment(part: DocumentInstallment, index: number) {
    const label = 'Parcela ' + (part.number || (index + 1));
    setFields(previous => ({ ...previous, dueDate: part.dueDate, total: part.total,
      description: ((fields.description.split(' · Parcela ')[0] || 'Nota fiscal') + ' · ' + label).slice(0, 240) }));
    chooseMode('schedule');
  }

  function stopReading() {
    task.current?.abort();
    task.current = null;
    setProcessing(null);
    setStatus('Leitura interrompida. Você pode preencher os dados manualmente.');
  }

  async function readFile(selected: File) {
    if (!documentFileKind(selected) || selected.size < 1 || selected.size > maxDocumentBytes) {
      setError('Escolha um arquivo JPEG, PNG, PDF ou XML de NF-e de até 6 MB.');
      return;
    }
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    const { signal } = controller;
    setFile(selected);
    setFileKey(key => key + 1);
    setSha256('');
    setProcessing({ label: 'Verificando o arquivo', percent: 0 });
    setError('');
    setStatus('');
    setFlagged(false);
    setFields({ ...emptyDocumentFields, ...seed.fields });
    setInstallments([]);
    setFiscal(emptyFiscalDocument());
    setConfidence({});
    setOriginalKind('');
    setProof(null);
    setProofConfirmed(false);
    setAllParts(false);
    setMatches([]);
    setSuggestions(null);
    setDuplicateReason('');
    setCashConfirmed(false);
    setCreateSupplier(false);
    const timer = window.setTimeout(() => {
      if (task.current !== controller) return;
      stopReading();
      setStatus('A leitura demorou mais que o esperado. Confira o original e preencha manualmente.');
    }, 90_000);
    try {
      const hash = await fingerprintDocument(selected);
      if (signal.aborted) return;
      setSha256(hash);
      const result = await readFinanceDocument(selected, signal, (label, percent) => {
        if (!signal.aborted) setProcessing({ label, percent });
      });
      if (signal.aborted) return;
      const { installments: recognizedInstallments, fiscal: fiscalDraft, confidence: confidenceDraft, ...recognizedFieldsOnly } = result.fields;
      const recognized = Object.fromEntries(Object.entries(recognizedFieldsOnly).filter(([, value]) => value));
      setFields({ ...emptyDocumentFields, ...seed.fields, ...recognized });
      setInstallments(recognizedInstallments);
      setFiscal(fiscalDraft ?? emptyFiscalDocument());
      setConfidence(confidenceDraft ?? {});
      setOriginalKind(result.fields.kind);
      setFlagged(Boolean(result.warning));
      setStatus(result.warning || (Object.keys(recognized).length ? 'Confira os campos preenchidos e complete os que estiverem faltando.'
        : 'Nenhum campo foi reconhecido com segurança. Você pode preencher os dados manualmente.'));
      const recognizedFields = { ...emptyDocumentFields, ...seed.fields, ...recognized };
      if (recognizedFields.taxId || recognizedFields.party || recognizedFields.accessKey || recognizedFields.pixId || recognizedFields.total) {
        setProcessing({ label: 'Consultando correspondências no Financeiro', percent: 98 });
        await inspect(recognizedFields, hash, signal, fiscalDraft).catch(() => undefined);
      }
    } catch {
      if (!signal.aborted) setStatus('Não foi possível reconhecer o texto deste arquivo. Confira a prévia e preencha os dados manualmente.');
    } finally {
      window.clearTimeout(timer);
      if (task.current === controller) { task.current = null; setProcessing(null); }
    }
  }

  function pick(accept: string) {
    if (!picker.current) return;
    picker.current.accept = accept;
    picker.current.click();
  }

  async function inspect(fieldsToCheck: DocumentFields, hash = sha256, signal?: AbortSignal, fiscalToCheck = fiscal) {
    const response = await fetch('/api/finance/documents', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ fields: fieldsToCheck, fiscal: { ...fiscalToCheck, items: [] }, sha256: hash, receiptId: replaced?.id }),
    });
    const result = await response.json() as DocumentInspection & { error?: string };
    if (!response.ok) throw new Error(result.error ?? 'Não foi possível consultar o histórico financeiro.');
    if (!signal?.aborted) {
      setMatches(result.matches);
      setSuggestions(result.suggestions);
    }
    return result;
  }

  async function check() {
    if (!sha256 || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await inspect(fields);
      if (!result.matches.length) setStatus('Nenhum lançamento semelhante encontrado.');
    } catch {
      setError('Não foi possível consultar o histórico. Verifique a conexão e tente novamente.');
    } finally { pending.current = false; setBusy(false); }
  }

  async function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || processing || !mode || !file || !sha256 || blockedOperation || movingMoney && !cashConfirmed) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const reviewed = {
      ...options, fields, installments, mode, sha256, targetId: targetId || undefined, receiptId: replaced?.id,
      fiscal, fiscalId: stored?.id, revision: stored?.revision, catalog: !replaced, useInstallments: allParts, originalKind, proofConfirmed, proofType, proofPixId,
      accountId: movingMoney && options.accountId !== '0' ? options.accountId : '',
      supplierId: creating && fields.direction !== 'income' ? options.supplierId : '',
      clientId: (onlyDocument || creating && fields.direction === 'income') ? options.clientId : '',
      createSupplier: creating && fields.direction !== 'income' && createSupplier,
      cashConfirmed, confirmed: true, duplicateReason: duplicateReason.trim(),
      confirmedDuplicates: duplicateReason.trim() ? conflicts.map(item => item.id).sort((a, b) => a - b) : [],
    };
    try {
      const fingerprint = JSON.stringify([reviewed, proof && movingMoney ? await fingerprintDocument(proof) : null]);
      if (request.current.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
      const form = new FormData();
      form.set('review', JSON.stringify({ ...reviewed, requestId: request.current.id }));
      form.set('document', file);
      if (proof && movingMoney) form.set('proof', proof);
      const response = await fetch('/api/finance/documents', { method: 'PUT', body: form });
      const result = await response.json() as { error?: string; matches?: DocumentMatch[] };
      if (!response.ok) {
        if (result.matches) { setMatches(result.matches); setDuplicateReason(''); }
        throw new Error(result.error ?? 'Não foi possível confirmar a operação.');
      }
      onSaved(mode);
    } catch (failure) {
      setError(failure instanceof TypeError ? 'Não foi possível confirmar a conexão. Tente novamente para conferir o envio.'
        : failure instanceof Error ? failure.message : 'Não foi possível confirmar a operação.');
    } finally { pending.current = false; setBusy(false); }
  }

  const chooseFile = (input: HTMLInputElement) => {
    const selected = input.files?.[0];
    input.value = '';
    if (selected) void readFile(selected);
  };
  const confirmLabel = replaced ? 'Confirmar substituição' : mode === 'link' || mode === 'linkPayment' ? 'Confirmar vínculo'
    : mode === 'pending' ? 'Salvar pendente' : mode === 'archive' ? 'Arquivar documento' : mode === 'edit' ? 'Salvar revisão' : 'Confirmar lançamento';
  const principal = (readCents(fields.total) ?? 0) + (readCents(fields.discount) ?? 0)
    - (readCents(fields.interest) ?? 0) - (readCents(fields.penalty) ?? 0);

  return <Dialog open={open} onOpenChange={shown => { if (!shown && !pending.current) onClose(); }}>
    <DialogContent className="app-dialog enterprise-finance-dialog finance-document-dialog" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{stored ? 'Revisar documento fiscal' : replaced ? 'Substituir comprovante' : 'Digitalizar documento'}</DialogTitle>
        <DialogDescription>{replaced ? replaced.name : 'Fotografe ou selecione o documento. Confira os dados antes de salvar.'}</DialogDescription>
      </DialogHeader>
      <div>
        <input type="file" ref={picker} hidden accept={documentAccept} onChange={event => chooseFile(event.currentTarget)}/>
        <input type="file" ref={camera} hidden accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event => chooseFile(event.currentTarget)}/>
        {!file && stored ? <p className="finance-muted">Carregando o original…</p> : !file ? <>
          <div className="finance-document-sources">
            <Button type="button" variant="outline" onClick={() => camera.current?.click()}><Camera/>Tirar foto</Button>
            <Button type="button" variant="outline" onClick={() => pick('image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp')}><ImagePlus/>Galeria de imagens</Button>
            <Button type="button" variant="outline" onClick={() => pick(documentAccept)}><Upload/>Anexar arquivo</Button>
            <Button type="button" variant="outline" onClick={() => pick('application/pdf,.pdf')}><FileText/>Importar PDF</Button>
            <Button type="button" variant="outline" onClick={() => pick('application/xml,text/xml,.xml')}><CodeXml/>Importar XML de NF-e</Button>
          </div>
          <p className="finance-muted">JPEG, PNG, WEBP, PDF ou XML fiscal, até 6 MB. A leitura é feita neste dispositivo.</p>
        </> : <>
          <div className="finance-document-source">
            <strong>{file.name}</strong>
            {!stored && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => pick(documentAccept)}>Trocar arquivo</Button>}
            {!processing && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void readFile(file)}>Digitalizar novamente</Button>}
          </div>
          {processing && <div className="finance-document-progress">
            <output>{processing.label}…</output>
            <progress aria-label="Progresso da digitalização" value={processing.percent} max={100}/>
            <Button type="button" variant="outline" size="sm" disabled={!sha256} onClick={stopReading}>Preencher manualmente</Button>
          </div>}
          {status && <output className={'finance-document-result ' + (flagged ? 'finance-document-warning' : 'finance-muted')}>{status}</output>}
        </>}
      </div>
      {file && !processing && <form onSubmit={save}>
        <div className="finance-document-review">
          <section className="finance-document-original" aria-label="Original do documento">
            <h3>Documento original</h3>
            <DocumentPreview key={fileKey} file={file}/>
          </section>
          <fieldset className="enterprise-finance-form" disabled={busy}>
            {!replaced && mode !== 'edit' && <div className="finance-form-full">
              <FinanceField label="Como usar este documento"><select required value={mode} onChange={event => chooseMode(event.target.value as DocumentMode)}>
                <option value="">Selecione a operação</option>
                {Object.entries(documentModes).map(([key, label]) => <option value={key} key={key}
                  disabled={Boolean(recordedPix && !['link', 'linkPayment', 'pending', 'archive'].includes(key))}>{label}</option>)}
              </select></FinanceField>
              {(recordedPix || needsProof) && <p className="finance-muted">{recordedPix ? documentPixRecordedMessage : documentPaymentProofMessage}</p>}
            </div>}
            {(mode === 'link' || mode === 'linkPayment' || mode === 'settle') && !replaced && <div className="finance-form-full">
              <FinanceField label="Lançamento de destino"><select required value={targetId} onChange={event => chooseMode(mode, event.target.value)}>
                <option value="">Selecione o lançamento</option>
                {recordedPix ? <option value={recordedPix.id}>#{recordedPix.id} · {recordedPix.description}</option>
                  : (mode === 'settle' ? titleOptions.flatMap(item => item.entry ? [item.entry] : []) : mode === 'linkPayment'
                    ? data.entries.filter(entry => entry.status === 'realized' && !entry.details?.reversesId) : data.entries).map(entry =>
                  <option key={entry.id} value={entry.id}>#{entry.id} · {dateLabel(cashDate(entry))} · {centsMoney(ledgerCents(entry.amount))} · {entry.description}</option>)}
              </select></FinanceField>
              {target && <p className="finance-muted">{target.description}{title ? ' · Saldo em aberto ' + centsMoney(title.openCents) : ''}</p>}
            </div>}
            <FinanceField label="Tipo de documento"><select value={fields.kind} onChange={event => update('kind', event.target.value as DocumentFields['kind'])}>
              <option value="">A identificar</option>
              {Object.entries(documentKinds).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select></FinanceField>
            {(fields.kind === 'boleto' || fields.barcode || fields.digitableLine) && <>
              <div className="finance-form-full"><FinanceField label="Linha digitável">
                <Input inputMode="numeric" maxLength={64} value={fields.digitableLine} onChange={event => updateBoletoCode('digitableLine', event.target.value)}/>
              </FinanceField></div>
              <div className="finance-form-full"><FinanceField label="Código de barras">
                <Input inputMode="numeric" maxLength={64} value={fields.barcode} onChange={event => updateBoletoCode('barcode', event.target.value)}/>
              </FinanceField></div>
            </>}
            {installments.length > 0 && <section className="finance-form-full" aria-label="Parcelas identificadas">
              <h3>Parcelas identificadas</h3>
              {mode === 'schedule' && installments.length > 1 && <label className="finance-document-checkbox"><input type="checkbox" checked={allParts}
                onChange={event => setAllParts(event.target.checked)}/>Gerar um título por parcela confirmada</label>}
              <ul className="finance-history">{installments.map((part, index) => <li key={index}>
                <strong>Parcela {part.number || index + 1}</strong>
                <small>{part.dueDate ? dateLabel(part.dueDate) : 'Confira o vencimento'} · {part.total ? 'R$ ' + part.total : 'Confira o valor'}</small>
                {!replaced && !recordedPix && part.dueDate && part.total &&
                  <Button type="button" variant="outline" size="sm" onClick={() => chooseInstallment(part, index)}>Usar parcela {part.number || index + 1}</Button>}
                {allParts && <div className="fiscal-item-edit">
                  <Input aria-label={`Vencimento da parcela ${index + 1}`} type="date" required value={part.dueDate} onChange={event => {
                    const dueDate = event.target.value;
                    setInstallments(previous => previous.map((item, at) => at === index ? { ...item, dueDate } : item));
                  }}/>
                  <Input aria-label={`Valor da parcela ${index + 1}`} required inputMode="decimal" value={part.total} onChange={event => {
                    const total = event.target.value;
                    setInstallments(previous => previous.map((item, at) => at === index ? { ...item, total } : item));
                  }}/>
                </div>}
              </li>)}</ul>
            </section>}
            {(creating || onlyDocument) && <FinanceField label="Tipo financeiro"><select required={creating} value={fields.direction} onChange={event => update('direction', event.target.value as DocumentFields['direction'])}>
              <option value="">Selecione</option>
              {(['income', 'expense', 'cost', 'investment'] as const).map(key => <option value={key} key={key}>{financialTypes[key]}</option>)}
            </select></FinanceField>}
            {fieldLabels.map(([name, label, max]) => {
              if ((name === 'accessKey' && !fiscalType && !fields.accessKey) || (name === 'pixId' && fields.kind !== 'pix' && !fields.pixId)
                || ((name === 'penalty' || name === 'interest') && mode !== 'settle' && !fields[name])) return null;
              const date = name.endsWith('Date');
              const required = (creating && (name === 'issueDate' || name === 'description')) || (mode === 'schedule' && !allParts && name === 'dueDate')
                || (movingMoney && name === 'movementDate') || ((creating || mode === 'settle') && name === 'total');
              return <div key={name} className={name === 'description' || name === 'accessKey' ? 'finance-form-full' : undefined}>
                <FinanceField label={license && name === 'method' ? 'Forma de pagamento da licença' : label}>
              {license && name === 'method' ? <select value={Object.entries(paymentMethods).find(([key, value]) => key === fields.method || value === fields.method)?.[0] ?? ''}
                    onChange={event => update('method', event.target.value)} required>
                    <option value="">Selecione</option>
                    {Object.entries(paymentMethods).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
                  </select> : <Input value={fields[name]} type={date ? 'date' : 'text'} maxLength={max} inputMode={amounts.includes(name) ? 'decimal' : undefined}
                    required={required} min={date ? '1900-01-01' : undefined} max={date ? (movingMoney && name === 'movementDate' ? data.today : '2199-12-31') : undefined}
                    placeholder={required ? 'Confira no documento' : undefined} onChange={event => update(name, event.target.value)}/>}
                  {required && !fields[name] && <small className="finance-document-missing">Preencha após conferir.</small>}
                </FinanceField>
                <FieldConfidence value={confidence[name]}/>
              </div>;
            })}
            {fiscalType && <FiscalEditor value={fiscal} confidence={confidence} change={setFiscal}/>}
            {fiscalType && !fields.description.includes(' · Parcela ') && fiscalArithmetic({ ...fields, fiscal, installments }).map(issue =>
              <output key={issue.message} className="finance-form-full finance-document-warning">{issue.message}</output>)}
            {onlyDocument && <>
              <FinanceField label="Categoria financeira"><select value={options.categoryId} onChange={event => configure('categoryId', event.target.value)}>
                <option value="">Sem categoria</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select></FinanceField>
              <FinanceField label="Centro de custo"><select value={options.costCenterId} onChange={event => configure('costCenterId', event.target.value)}>
                <option value="">Sem centro de custo</option>{centers.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select></FinanceField>
              <FinanceField label="Cliente"><select value={options.clientId} onChange={event => configure('clientId', event.target.value)}>
                <option value="">Sem vínculo</option>{data.clients.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select></FinanceField>
            </>}
            {creating && <>
              <FinanceField label="Competência"><Input type="date" min="1900-01-01" max="2199-12-31" value={options.competenceDate || fields.issueDate}
                onChange={event => configure('competenceDate', event.target.value)}/></FinanceField>
              <FinanceField label="Categoria financeira"><select value={options.categoryId} onChange={event => configure('categoryId', event.target.value)}>
                <option value="">Informar categoria</option>{categories.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
              </select></FinanceField>
              {!options.categoryId && <FinanceField label="Nome da categoria">
                <Input value={options.category} list={categoryOptions} maxLength={100} required onChange={event => configure('category', event.target.value)}/>
                <datalist id={categoryOptions}>{(fields.direction ? suggestedCategories[fields.direction] : []).map(name => <option key={name} value={name}>{name}</option>)}</datalist>
              </FinanceField>}
              <FinanceField label="Centro de custo"><select value={options.costCenterId} onChange={event => configure('costCenterId', event.target.value)}>
                <option value="">Sem centro de custo</option>{centers.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
              </select></FinanceField>
              {fields.direction === 'income' ? <FinanceField label="Cliente"><select value={options.clientId} onChange={event => configure('clientId', event.target.value)}>
                <option value="">Sem vínculo</option>{data.clients.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
              </select></FinanceField> : <FinanceField label="Fornecedor cadastrado"><select value={options.supplierId} onChange={event => {
                configure('supplierId', event.target.value);
                setCreateSupplier(false);
              }}>
                <option value="">Sem vínculo</option>{suppliers.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
              </select></FinanceField>}
              {fields.direction && fields.direction !== 'income' && !options.supplierId && fields.party && documentTaxId(fields.taxId) && !suggestions?.supplierId
                && <label className="finance-document-checkbox finance-form-full"><input type="checkbox" checked={createSupplier} onChange={event => {
                  setCreateSupplier(event.target.checked);
                  setCashConfirmed(false);
                }}/>Cadastrar fornecedor com o CPF ou CNPJ informado</label>}
            </>}
            {movingMoney && <>
              {needsProof && <>
                <div className="finance-form-full"><FinanceField label="Comprovante de pagamento separado (até 2 MB)">
                  <Input required type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={event => {
                    const selected = event.target.files?.[0] ?? null;
                    if (selected && selected.size > 2 * 1024 * 1024) { event.target.value = ''; setError('O comprovante separado precisa ter até 2 MB.'); setProof(null); }
                    else { setProof(selected); setError(''); }
                    setProofConfirmed(false);
                  }}/>
                </FinanceField></div>
                {proof && <div className="finance-form-full"><DocumentPreview file={proof}/></div>}
                <FinanceField label="Tipo do comprovante"><select required value={proofType} onChange={event => {
                  setProofType(event.target.value); setProofConfirmed(false);
                }}>
                  <option value="">Selecione</option>{(['pix', 'transfer', 'receipt', 'proof'] as const).map(type =>
                    <option key={type} value={type}>{documentKinds[type]}</option>)}
                </select></FinanceField>
                {proofType === 'pix' && <FinanceField label="Identificador PIX do comprovante"><Input maxLength={64}
                  value={proofPixId} onChange={event => { setProofPixId(event.target.value); setProofConfirmed(false); }}/></FinanceField>}
                <label className="finance-document-checkbox finance-form-full"><input type="checkbox" required checked={proofConfirmed}
                  onChange={event => setProofConfirmed(event.target.checked)}/>Conferi o comprovante separado com o valor e a data da operação.</label>
              </>}
              <FinanceField label="Conta bancária ou caixa"><select required value={archivedAccountSelected ? '' : options.accountId || '0'}
                onChange={event => configure('accountId', event.target.value)}>
                <option value="" disabled>Selecione uma conta ativa</option>
                <AccountOptions accounts={data.accounts}/>
              </select></FinanceField>
              {title && <div className="finance-form-full finance-muted">Principal aplicado à conta <strong>{centsMoney(principal)}</strong></div>}
              <label className="finance-document-checkbox finance-form-full"><input type="checkbox" required checked={cashConfirmed} onChange={event => setCashConfirmed(event.target.checked)}/>
                Confirmo que o pagamento ou recebimento já ocorreu.
              </label>
            </>}
          </fieldset>
        </div>
        <section className="finance-document-matches" aria-label="Verificação de lançamentos">
          <Button type="button" size="sm" variant="outline" disabled={busy || !sha256} onClick={() => void check()}>Verificar duplicidades e sugestões</Button>
          {suggestions && Object.values(suggestions).some(Boolean) && <div className="finance-document-suggestions">
            <strong>Sugestões com base no histórico</strong>
            {([
              ['supplierId', 'Fornecedor', suppliers], ['categoryId', 'Categoria', categories], ['costCenterId', 'Centro de custo', centers],
              ['accountId', 'Conta', data.accounts.filter(account => !account.archivedAt)], ['clientId', 'Cliente', data.clients],
            ] as const).map(([key, label, values]) => {
              const value = values.find(item => item.id === suggestions[key]);
              if (!value) return null;
              return <div key={key}>
                <span>{label} · {value.name}</span>
                {(key === 'accountId' ? movingMoney : creating && (key !== 'supplierId' || fields.direction !== 'income')) &&
                  <Button type="button" variant="ghost" size="sm" disabled={busy || options[key] === String(value.id)} onClick={() => {
                    configure(key, String(value.id));
                    if (key === 'supplierId') setCreateSupplier(false);
                  }}>Usar {label.toLowerCase()}</Button>}
              </div>;
            })}
          </div>}
          {matches.length > 0 && <div className="finance-document-warning">
            <strong>Possíveis correspondências</strong>
            <ul className="finance-history">{matches.map(match => <li key={match.id}>
              <strong>#{match.id} · {match.description}</strong>
              <small>{match.reason} · {dateLabel(match.date)} · {centsMoney(ledgerCents(match.amount))}</small>
              <div className="finance-document-match-actions">
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onInspect(match.id)}>Conferir lançamento</Button>
                {!replaced && (!recordedPix || match.id === recordedPix.id) &&
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => chooseMode('link', String(match.id))}>Vincular</Button>}
                {!replaced && !needsProof && !recordedPix && titleOptions.some(item => item.entry?.id === match.id) &&
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => chooseMode('settle', String(match.id))}>Registrar baixa</Button>}
              </div>
            </li>)}</ul>
            {!onlyDocument && conflicts.length > 0 && <FinanceField label="Motivo para prosseguir mesmo com possíveis duplicidades">
              <Input required maxLength={220} value={duplicateReason} disabled={busy} onChange={event => setDuplicateReason(event.target.value)}/>
            </FinanceField>}
          </div>}
        </section>
        {error && <p className="finance-error" role="alert">{error}</p>}
        <div className="enterprise-finance-actions">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button type="submit" disabled={busy || !mode || !sha256 || blockedOperation || movingMoney && !cashConfirmed}>{busy ? 'Aguarde…' : confirmLabel}</Button>
        </div>
      </form>}
      {(!file || processing) && <>
        {error && <p className="finance-error" role="alert">{error}</p>}
        <div className="enterprise-finance-actions"><Button type="button" variant="outline" onClick={onClose}>Cancelar</Button></div>
      </>}
    </DialogContent>
  </Dialog>;
}
