import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Building2,
  CheckCircle2,
  Clock,
  FileAudio,
  GitMerge,
  Image as ImageIcon,
  Link2,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  Company,
  SourceMapping,
  Ticket,
  TicketPriority,
  TicketStatus,
  TicketType,
} from '../../shared/types';
import { api, getTicketConfidenceMeta } from '../api';

interface TicketDrawerProps {
  ticketId: number | null;
  allTickets: Ticket[];
  companies: Company[];
  sources: SourceMapping[];
  lowConfidenceThreshold: number;
  onClose: () => void;
  onUpdated: () => void;
  onSelectTicket: (id: number) => void;
}

const STATUS_LABELS: Record<TicketStatus, string> = {
  nuevo: 'Nuevo',
  en_progreso: 'En progreso',
  resuelto: 'Resuelto',
  descartado: 'Descartado',
};

export function TicketDrawer({
  ticketId,
  allTickets,
  companies,
  sources,
  lowConfidenceThreshold,
  onClose,
  onUpdated,
  onSelectTicket,
}: TicketDrawerProps) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loading, setLoading] = useState(false);
  const [notes, setNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [linkingChat, setLinkingChat] = useState(false);
  const [showNotTicketBox, setShowNotTicketBox] = useState(false);
  const [notTicketReason, setNotTicketReason] = useState('');
  const [markingNotTicket, setMarkingNotTicket] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [merging, setMerging] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState<string | null>(null);

  useEffect(() => {
    if (!ticketId) {
      setTicket(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setShowNotTicketBox(false);
    setNotTicketReason('');
    setMergeTargetId('');
    setRegenerateError(null);
    api
      .getTicket(ticketId)
      .then((t) => {
        if (!cancelled) {
          setTicket(t);
          setNotes(t.internalNotes || '');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ticketId]);

  if (!ticketId) return null;

  const matchingSource = ticket
    ? sources.find((s) => s.jid === ticket.chatJid || s.altJid === ticket.chatJid)
    : undefined;

  async function handlePatch(patch: {
    status?: TicketStatus;
    priority?: TicketPriority;
    type?: TicketType;
    companyId?: number | null;
    internalNotes?: string;
    confidenceReviewed?: boolean;
  }) {
    if (!ticket) return;
    const updated = await api.updateTicket(ticket.id, patch);
    setTicket(updated);
    onUpdated();
  }

  async function handleSaveNotes() {
    if (!ticket) return;
    setSavingNotes(true);
    try {
      await handlePatch({ internalNotes: notes });
    } finally {
      setSavingNotes(false);
    }
  }

  async function handleLinkChatToCompany(companyId: number) {
    if (!matchingSource) return;
    setLinkingChat(true);
    try {
      await api.updateSource(matchingSource.id, {
        companyId,
        applyToExistingTickets: true,
      });
      if (ticket) {
        const refreshed = await api.getTicket(ticket.id);
        setTicket(refreshed);
      }
      onUpdated();
    } finally {
      setLinkingChat(false);
    }
  }

  const mergeCandidates = ticket
    ? allTickets
        .filter((t) => t.id !== ticket.id && t.status !== 'descartado')
        .sort((a, b) => {
          const score = (x: Ticket) => {
            if (x.chatJid === ticket.chatJid || (ticket.senderPhone && x.senderPhone === ticket.senderPhone)) {
              return 3;
            }
            if (ticket.companyId && x.companyId === ticket.companyId) return 2;
            return 1;
          };
          return score(b) - score(a);
        })
    : [];

  async function handleMergeWithTarget() {
    if (!ticket || !mergeTargetId) return;
    const targetId = Number(mergeTargetId);
    setMerging(true);
    try {
      // Absorb selected ticket into current ticket
      const updated = await api.mergeTickets(ticket.id, [targetId]);
      setTicket(updated);
      setMergeTargetId('');
      onUpdated();
      onSelectTicket(updated.id);
    } finally {
      setMerging(false);
    }
  }

  async function handleRegenerateSummary() {
    if (!ticket) return;
    setRegenerating(true);
    setRegenerateError(null);
    try {
      const updated = await api.regenerateTicketSummary(ticket.id);
      setTicket(updated);
      onUpdated();
    } catch (err: unknown) {
      setRegenerateError(
        err instanceof Error ? err.message : 'No se pudo regenerar con IA'
      );
    } finally {
      setRegenerating(false);
    }
  }

  async function handleMarkNotATicket(e: React.FormEvent) {
    e.preventDefault();
    if (!ticket) return;
    setMarkingNotTicket(true);
    try {
      await api.markNotATicket(ticket.id, notTicketReason.trim());
      onUpdated();
      onClose();
    } finally {
      setMarkingNotTicket(false);
    }
  }

  async function handleDelete() {
    if (!ticket) return;
    if (!confirm('¿Eliminar este ticket? Los mensajes originales seguirán en el historial.')) {
      return;
    }
    await api.deleteTicket(ticket.id);
    onUpdated();
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-zinc-950/30 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={onClose} />
      <aside className="relative z-10 flex h-full w-full max-w-xl flex-col bg-white shadow-2xl border-l border-zinc-200">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-zinc-200 px-6 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              <span className="font-mono font-medium">#{ticketId}</span>
              {ticket && (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    {ticket.isGroup ? <Users className="h-3.5 w-3.5" /> : <MessageSquare className="h-3.5 w-3.5" />}
                    {ticket.chatName}
                  </span>
                </>
              )}
            </div>
            <h2 className="mt-1 text-lg font-semibold text-zinc-900 leading-snug">
              {loading ? 'Cargando ticket...' : ticket?.title || 'Ticket'}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition"
            aria-label="Cerrar panel"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        {loading || !ticket ? (
          <div className="flex-1 p-6 space-y-4">
            <div className="h-20 rounded-xl bg-zinc-100 animate-pulse" />
            <div className="h-32 rounded-xl bg-zinc-100 animate-pulse" />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
            {/* Quick Controls Grid */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-600 mb-1">Estado</label>
                <select
                  value={ticket.status}
                  onChange={(e) => void handlePatch({ status: e.target.value as TicketStatus })}
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 focus:border-emerald-600 focus:outline-none"
                >
                  {(Object.keys(STATUS_LABELS) as TicketStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 mb-1">Prioridad</label>
                <select
                  value={ticket.priority}
                  onChange={(e) => void handlePatch({ priority: e.target.value as TicketPriority })}
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 focus:border-emerald-600 focus:outline-none"
                >
                  <option value="alta">Alta (Urgente)</option>
                  <option value="media">Media</option>
                  <option value="baja">Baja</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 mb-1">Tipo</label>
                <select
                  value={ticket.type}
                  onChange={(e) => void handlePatch({ type: e.target.value as TicketType })}
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 focus:border-emerald-600 focus:outline-none"
                >
                  <option value="bug">Bug (Fallo técnico)</option>
                  <option value="soporte">Soporte (Operación / Datos)</option>
                  <option value="mejora">Mejora (Nueva regla / función)</option>
                  <option value="consulta">Consulta (Pregunta)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 mb-1">Empresa</label>
                <select
                  value={ticket.companyId ?? ''}
                  onChange={(e) =>
                    void handlePatch({
                      companyId: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 focus:border-emerald-600 focus:outline-none"
                >
                  <option value="">Sin asignar</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Low-Confidence Warning Banner */}
            {(() => {
              const conf = getTicketConfidenceMeta(ticket, lowConfidenceThreshold);
              if (!conf.isLowConfidence) return null;
              return (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">
                        Certeza justa al clasificar (umbral: {conf.thresholdPct}%)
                      </p>
                      <p className="text-amber-800 mt-0.5">
                        {conf.classPct !== null ? `Tipo: ${conf.classPct}%` : ''}
                        {conf.classPct !== null && conf.prioPct !== null ? ' · ' : ''}
                        {conf.prioPct !== null ? `Prioridad: ${conf.prioPct}%` : ''}. Revisa si
                        realmente es ticket, ajusta tipo/prioridad o confirma que está correcto.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePatch({ confidenceReviewed: true })}
                    className="shrink-0 rounded-lg bg-amber-900 px-3 py-1.5 font-semibold text-white hover:bg-amber-800 transition"
                  >
                    Confirmar OK
                  </button>
                </div>
              );
            })()}

            {/* Smart Banner to remember this chat -> company mapping */}
            {ticket.companyId && matchingSource && matchingSource.companyId !== ticket.companyId && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                <div className="flex items-center gap-2">
                  <Link2 className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>
                    ¿Asociar siempre <strong>{matchingSource.displayName}</strong> a{' '}
                    <strong>{ticket.companyName}</strong> para futuros mensajes?
                  </span>
                </div>
                <button
                  disabled={linkingChat}
                  onClick={() => void handleLinkChatToCompany(ticket.companyId!)}
                  className="shrink-0 rounded-lg bg-emerald-700 px-3 py-1.5 font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {linkingChat ? 'Guardando...' : 'Asociar siempre'}
                </button>
              </div>
            )}

            {/* AI Summary */}
            <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-600">
                  <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                  Descripción consolidada
                </span>
                <div className="flex items-center gap-2">
                  {ticket.detectedCompany && !ticket.companyId && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                      <Building2 className="h-3 w-3" />
                      IA detectó: {ticket.detectedCompany}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={regenerating}
                    onClick={() => void handleRegenerateSummary()}
                    title="Re-escribir título y descripción usando todos los mensajes del ticket"
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 transition"
                  >
                    <RefreshCw className={`h-3 w-3 ${regenerating ? 'animate-spin' : ''}`} />
                    {regenerating ? 'Redactando...' : 'Regenerar con IA'}
                  </button>
                </div>
              </div>
              <p className="text-sm text-zinc-800 whitespace-pre-line leading-relaxed">
                {ticket.summary}
              </p>
              {regenerateError && (
                <p className="text-xs text-red-600">{regenerateError}</p>
              )}
              {ticket.aiReasoning && (
                <p className="text-xs text-zinc-500 border-t border-zinc-200/80 pt-2">
                  Criterio: {ticket.aiReasoning}
                  {ticket.manualClassificationLock
                    ? ' · Tipo/prioridad fijados manualmente'
                    : ticket.confidenceReviewed
                      ? ' · Revisado manualmente ✓'
                      : ''}
                </p>
              )}
            </div>

            {/* Original WhatsApp Messages */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 mb-2.5">
                Mensajes originales de WhatsApp ({ticket.messages?.length ?? 0})
              </h3>
              <div className="space-y-2.5">
                {(ticket.messages || []).map((m) => {
                  const mediaFilename = m.mediaPath ? m.mediaPath.split('/').pop() : null;
                  return (
                    <div
                      key={m.id}
                      className="rounded-xl border border-zinc-200 bg-white p-3.5 text-sm shadow-2xs"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-zinc-500 mb-1">
                        <span className="font-semibold text-zinc-800">
                          {m.senderName}
                          {m.senderPhone ? ` · +${m.senderPhone}` : ''}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {new Date(m.receivedAt).toLocaleString('es-MX', {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-zinc-800 whitespace-pre-wrap">{m.body}</p>

                      {m.mediaType === 'audio' && mediaFilename && (
                        <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-zinc-50 p-2 border border-zinc-200">
                          <FileAudio className="h-4 w-4 text-emerald-600 shrink-0" />
                          <audio
                            controls
                            src={`/api/media/${encodeURIComponent(mediaFilename)}`}
                            className="h-8 w-full"
                          />
                        </div>
                      )}

                      {m.mediaType === 'image' && mediaFilename && (
                        <div className="mt-2.5">
                          <a
                            href={`/api/media/${encodeURIComponent(mediaFilename)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:underline mb-1"
                          >
                            <ImageIcon className="h-3.5 w-3.5" />
                            Abrir imagen completa
                          </a>
                          <img
                            src={`/api/media/${encodeURIComponent(mediaFilename)}`}
                            alt="Adjunto de WhatsApp"
                            className="max-h-56 rounded-lg border border-zinc-200 object-contain"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Merge with another ticket */}
            {mergeCandidates.length > 0 && (
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800">
                  <GitMerge className="h-3.5 w-3.5 text-emerald-700" />
                  ¿Hay otro ticket duplicado o sobre el mismo tema?
                </div>
                <div className="flex gap-2">
                  <select
                    value={mergeTargetId}
                    onChange={(e) => setMergeTargetId(e.target.value)}
                    className="flex-1 min-w-0 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 focus:border-emerald-600 focus:outline-none"
                  >
                    <option value="">Selecciona otro ticket para fusionar dentro de #{ticket.id}...</option>
                    {mergeCandidates.map((c) => {
                      const tag =
                        c.chatJid === ticket.chatJid ||
                        (ticket.senderPhone && c.senderPhone === ticket.senderPhone)
                          ? '[Misma persona]'
                          : ticket.companyId && c.companyId === ticket.companyId
                            ? '[Misma empresa]'
                            : `[${c.companyName}]`;
                      return (
                        <option key={c.id} value={String(c.id)}>
                          #{c.id} {tag} {c.title.slice(0, 50)}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    disabled={!mergeTargetId || merging}
                    onClick={() => void handleMergeWithTarget()}
                    className="shrink-0 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-40 transition"
                  >
                    {merging ? 'Fusionando...' : 'Fusionar'}
                  </button>
                </div>
              </div>
            )}

            {/* Mark as Not a Ticket (Feedback / Learning Loop) */}
            {ticket.status !== 'descartado' && (
              <div className="rounded-xl border border-amber-200/90 bg-amber-50/50 p-3.5">
                {!showNotTicketBox ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-xs text-zinc-700">
                      <p className="font-semibold text-zinc-900">¿Este mensaje no era un ticket?</p>
                      <p className="text-zinc-500">
                        Guárdalo en el repositorio para mejorar el filtro y la clasificación IA.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowNotTicketBox(true)}
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100/60 transition"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      No es un ticket
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleMarkNotATicket} className="space-y-2.5">
                    <p className="text-xs font-semibold text-zinc-900">
                      Guardar como ejemplo de "No es un ticket" y descartar
                    </p>
                    <input
                      type="text"
                      value={notTicketReason}
                      onChange={(e) => setNotTicketReason(e.target.value)}
                      placeholder="Motivo opcional (ej. solo confirmación, plática casual del grupo...)"
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-amber-600 focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowNotTicketBox(false)}
                        className="rounded-lg px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={markingNotTicket}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        {markingNotTicket ? 'Guardando...' : 'Confirmar y aprender'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Internal Notes */}
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-500 mb-1.5">
                Notas internas / seguimiento
              </label>
              <textarea
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Anota avances, fechas compromiso o a quién delegaste esto..."
                className="w-full rounded-xl border border-zinc-300 bg-white p-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:outline-none"
              />
              <div className="mt-2 flex items-center justify-between">
                <button
                  onClick={handleDelete}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 transition"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Eliminar ticket
                </button>
                <div className="flex items-center gap-2">
                  {ticket.status !== 'resuelto' && (
                    <button
                      onClick={() => void handlePatch({ status: 'resuelto' })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50 transition"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Marcar resuelto
                    </button>
                  )}
                  <button
                    disabled={savingNotes || notes === (ticket.internalNotes || '')}
                    onClick={() => void handleSaveNotes()}
                    className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 transition"
                  >
                    {savingNotes ? 'Guardando...' : 'Guardar notas'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
