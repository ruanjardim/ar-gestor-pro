'use client';

import type { ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  PencilLine,
  UserCheck,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type {
  CustomerDuplicateDetection,
  CustomerDuplicateMatch,
  CustomerDuplicateReportItem,
} from '@/lib/customer-duplicate-detection';

const riskLabel = {
  low: 'Risco baixo',
  moderate: 'Risco moderado',
  high: 'Risco alto',
} as const;
const matchedFieldLabel = {
  name: 'Nome',
  phone: 'Telefone',
  whatsapp: 'WhatsApp',
  phone_whatsapp: 'Telefone × WhatsApp',
} as const;

function riskClass(risk: CustomerDuplicateMatch['risk']) {
  return `duplicate-risk duplicate-risk-${risk}`;
}

function contactText(values: string[]) {
  return [...new Set(values.filter(Boolean))].join(' · ') || 'Não informado';
}

export function CustomerDuplicateDialog({
  open,
  detection,
  selectedClientId,
  current,
  justification,
  busy,
  error,
  existingDetails,
  onBack,
  onSelectClient,
  onJustificationChange,
  onUseExisting,
  onViewExisting,
  onComplement,
  onConfirmDistinct,
  onCancel,
}: {
  open: boolean;
  detection: CustomerDuplicateDetection | null;
  selectedClientId: number | null;
  current: { id?: number; name: string; phones: string[]; whatsapp: string };
  justification: string;
  busy: boolean;
  error: string;
  existingDetails: ReactNode;
  onBack: () => void;
  onSelectClient: (clientId: number) => void;
  onJustificationChange: (value: string) => void;
  onUseExisting: (match: CustomerDuplicateMatch) => void;
  onViewExisting: (match: CustomerDuplicateMatch) => void;
  onComplement: () => void;
  onConfirmDistinct: () => void;
  onCancel: () => void;
}) {
  const actionableMatches =
    detection?.matches.filter((match) => match.risk !== 'low') ?? [];
  const selected =
    actionableMatches.find((match) => match.id === selectedClientId) ??
    actionableMatches[0];
  const matchedFields = new Set(selected?.matchedFields ?? []);
  const highlightName = matchedFields.has('name');
  const highlightDraftPhone = matchedFields.has('phone') || selected?.crossMatches.phoneToWhatsapp;
  const highlightDraftWhatsapp = matchedFields.has('whatsapp') || selected?.crossMatches.whatsappToPhone;
  const highlightExistingPhone = matchedFields.has('phone') || selected?.crossMatches.whatsappToPhone;
  const highlightExistingWhatsapp = matchedFields.has('whatsapp') || selected?.crossMatches.phoneToWhatsapp;

  const close = () => {
    if (busy) return;
    if (existingDetails) onBack();
    else onComplement();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && open) close();
      }}
    >
      <DialogContent className="duplicate-dialog">
        <DialogHeader>
          {!existingDetails && <div className="duplicate-title-icon">
            <AlertTriangle />
          </div>}
          <DialogTitle>{existingDetails ? 'Cadastro existente' : 'Possível duplicidade de cliente'}</DialogTitle>
          <DialogDescription>
            {existingDetails ? 'Consulte os dados e volte à comparação para continuar o cadastro.' :
              'Identificamos um ou mais clientes com informações semelhantes. Confira os registros existentes ou complemente os dados para diferenciar este cliente antes de continuar.'}
          </DialogDescription>
        </DialogHeader>

        {existingDetails ? <>
          {existingDetails}
          <Button type="button" variant="outline" onClick={onBack}><ArrowLeft />Voltar à comparação</Button>
        </> : selected && (
          <>
            <div
              className="duplicate-match-picker"
              aria-label="Clientes semelhantes encontrados"
            >
              {actionableMatches.map((match) => (
                <button
                  type="button"
                  key={match.id}
                  aria-pressed={match.id === selected.id}
                  disabled={busy}
                  className={
                    match.id === selected.id ? 'duplicate-match-selected' : ''
                  }
                  onClick={() => onSelectClient(match.id)}
                >
                  <span>{match.internalCode}</span>
                  <strong>{match.name}</strong>
                  <small className={riskClass(match.risk)}>
                    {riskLabel[match.risk]}
                  </small>
                </button>
              ))}
            </div>

            <table
              className="duplicate-comparison"
              aria-label="Comparação dos cadastros"
            >
              <thead>
                <tr className="duplicate-comparison-head">
                  <th scope="col">Campo</th>
                  <th scope="col">{current.id ? `Cadastro atual #${current.id}` : 'Cadastro atual'}</th>
                  <th scope="col">{selected.internalCode} existente</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Nome completo</th>
                  <td className={highlightName ? 'duplicate-field-match' : undefined}>{current.name || 'Não informado'}</td>
                  <td className={highlightName ? 'duplicate-field-match' : undefined}>{selected.name}</td>
                </tr>
                <tr>
                  <th scope="row">Telefone</th>
                  <td className={highlightDraftPhone ? 'duplicate-field-match' : undefined}>{contactText(current.phones)}</td>
                  <td className={highlightExistingPhone ? 'duplicate-field-match' : undefined}>
                    {contactText([selected.phone, ...selected.phones])}
                  </td>
                </tr>
                <tr>
                  <th scope="row">WhatsApp</th>
                  <td className={highlightDraftWhatsapp ? 'duplicate-field-match' : undefined}>{current.whatsapp || 'Não informado'}</td>
                  <td className={highlightExistingWhatsapp ? 'duplicate-field-match' : undefined}>{selected.whatsapp || 'Não informado'}</td>
                </tr>
              </tbody>
            </table>

            <div className="duplicate-reasons">
              <div>
                <span>Nível de risco</span>
                <strong className={riskClass(selected.risk)}>
                  {riskLabel[selected.risk]}
                </strong>
              </div>
              <div>
                <span>Campos coincidentes</span>
                <strong>
                  {selected.matchedFields
                    .map((field) => matchedFieldLabel[field])
                    .join(', ') || 'Somente similaridade do nome'}
                </strong>
              </div>
              <div>
                <span>Motivo do alerta</span>
                <strong>{selected.reasons.join(' · ')}</strong>
              </div>
            </div>

            {matchedFields.size === 1 && highlightName && !current.phones.some(Boolean) && !current.whatsapp &&
              <p className="duplicate-contact-hint">Se tiver um telefone ou WhatsApp, inclua o contato para diferenciar os cadastros. Se não tiver, confirme que são pessoas distintas e explique o motivo.</p>}
            <label className="field-label duplicate-justification">
              <span>Justificativa para confirmar cliente distinto</span>
              <Textarea
                value={justification}
                onChange={(event) =>
                  onJustificationChange(event.currentTarget.value)
                }
                maxLength={500}
                disabled={busy}
                rows={3}
                placeholder="Ex.: homônimo legítimo ou contato compartilhado pela família."
              />
              <small>{justification.trim().length}/10 caracteres mínimos</small>
            </label>
            {error && <p className="duplicate-form-error" role="alert">{error}</p>}

            <div className="duplicate-actions">
              <Button
                type="button"
                disabled={busy}
                onClick={() => onUseExisting(selected)}
              >
                <UserCheck />
                Utilizar cliente existente
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onViewExisting(selected)}
              >
                <Eye />
                Visualizar cadastro existente
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onComplement}
              >
                <PencilLine />
                Complementar informações
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || justification.trim().length < 10}
                onClick={onConfirmDistinct}
              >
                <CheckCircle2 />
                Confirmar cliente distinto
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={onCancel}
              >
                <X />
                Cancelar cadastro
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function CustomerDuplicateReportDialog({
  open,
  loading,
  generatedAt,
  conflicts,
  onOpenChange,
}: {
  open: boolean;
  loading: boolean;
  generatedAt: string;
  conflicts: CustomerDuplicateReportItem[];
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="duplicate-report-dialog">
        <DialogHeader>
          <DialogTitle>Relatório de possíveis duplicidades</DialogTitle>
          <DialogDescription>
            Análise somente para conferência. Nenhum cliente foi excluído,
            alterado ou unificado automaticamente.
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="duplicate-report-empty">
            Analisando a base desta empresa…
          </p>
        ) : conflicts.length ? (
          <>
            <div className="duplicate-report-summary">
              <strong>{conflicts.length}</strong>
              <span>
                {conflicts.length === 1
                  ? 'conflito possível encontrado'
                  : 'conflitos possíveis encontrados'}
              </span>
              {generatedAt && (
                <small>
                  Gerado em {new Date(generatedAt).toLocaleString('pt-BR')}
                </small>
              )}
            </div>
            <div className="duplicate-report-list">
              {conflicts.map(({ current: client, conflict }) => (
                <article key={`${client.id}-${conflict.id}`}>
                  <header>
                    <strong>
                      #{client.id} {client.name}
                    </strong>
                    <span>×</span>
                    <strong>
                      {conflict.internalCode} {conflict.name}
                    </strong>
                  </header>
                  <p>{conflict.reasons.join(' · ')}</p>
                  <div>
                    <span>Telefone: {contactText([client.phone, ...client.phones])}<br />WhatsApp: {client.whatsapp || 'Não informado'}</span>
                    <span>Telefone: {contactText([conflict.phone, ...conflict.phones])}<br />WhatsApp: {conflict.whatsapp || 'Não informado'}</span>
                  </div>
                  <small className={riskClass(conflict.risk)}>
                    {riskLabel[conflict.risk]}
                  </small>
                </article>
              ))}
            </div>
          </>
        ) : (
          <p className="duplicate-report-empty">
            <CheckCircle2 />
            Nenhum conflito moderado ou alto foi encontrado na base desta
            empresa.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
