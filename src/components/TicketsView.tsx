import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Building2,
  CheckCircle2,
  CircleDot,
  Clock,
  GitMerge,
  Layers,
  ListFilter,
  MessageSquare,
  Search,
  Users,
  X,
} from 'lucide-react';
import type {
  AppSettingsPublic,
  Company,
  DashboardStats,
  Ticket,
  TicketPriority,
  TicketStatus,
  TicketType,
} from '../../shared/types';
import { api, formatRelativeTime, getTicketConfidenceMeta } from '../api';

interface TicketsViewProps {
  tickets: Ticket[];
  companies: Company[];
  stats: DashboardStats;
  settings: AppSettingsPublic | null;
  onSelectTicket: (id: number) => void;
  onRefresh: () => void;
  onGoToSettings: () => void;
}

const PRIORITY_STYLE: Record<TicketPriority, { label: string; badge: string; dot: string }> = {
  alta: {
    label: 'Alta',
    badge: 'bg-red-50 text-red-700 border-red-200',
    dot: 'bg-red-500',
  },
  media: {
    label: 'Media',
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
    dot: 'bg-amber-500',
  },
  baja: {
    label: 'Baja',
    badge: 'bg-zinc-100 text-zinc-600 border-zinc-200',
    dot: 'bg-zinc-400',
  },
};

const STATUS_META: Record<TicketStatus, { label: string; cls: string }> = {
  nuevo: { label: 'Nuevo', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  en_progreso: { label: 'En progreso', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  resuelto: { label: 'Resuelto', cls: 'bg-zinc-100 text-zinc-500 border-zinc-200' },
  descartado: { label: 'Descartado', cls: 'bg-zinc-100 text-zinc-400 border-zinc-200' },
};

const TYPE_META: Record<TicketType, { label: string; cls: string }> = {
  bug: { label: 'Bug', cls: 'bg-rose-600 text-white' },
  soporte: { label: 'Soporte', cls: 'bg-zinc-900 text-white' },
  mejora: { label: 'Mejora', cls: 'bg-indigo-50 text-indigo-700 border border-indigo-200' },
  consulta: { label: 'Consulta', cls: 'bg-sky-50 text-sky-700 border border-sky-200' },
};

const NEXT_STATUS: Record<TicketStatus, TicketStatus> = {
  nuevo: 'en_progreso',
  en_progreso: 'resuelto',
  resuelto: 'nuevo',
  descartado: 'nuevo',
};

export function TicketsView({
  tickets,
  companies,
  stats,
  settings,
  onSelectTicket,
  onRefresh,
  onGoToSettings,
}: TicketsViewProps) {
  const [groupByCompany, setGroupByCompany] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('active');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [companyFilter, setCompanyFilter] = useState<string>('all');
  const [onlyLowConfidence, setOnlyLowConfidence] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [primaryMergeId, setPrimaryMergeId] = useState<number | null>(null);
  const [merging, setMerging] = useState(false);

  const lowConfThreshold = settings?.lowConfidenceThreshold ?? 70;

  const lowConfidenceActiveCount = useMemo(
    () =>
      tickets.filter(
        (t) =>
          (t.status === 'nuevo' || t.status === 'en_progreso') &&
          getTicketConfidenceMeta(t, lowConfThreshold).isLowConfidence
      ).length,
    [tickets, lowConfThreshold]
  );

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets.filter((t) => {
      if (statusFilter === 'active') {
        if (t.status !== 'nuevo' && t.status !== 'en_progreso') return false;
      } else if (statusFilter !== 'all' && t.status !== statusFilter) {
        return false;
      }
      if (typeFilter !== 'all' && t.type !== typeFilter) return false;
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
      if (companyFilter === 'unassigned') {
        if (t.companyId !== null) return false;
      } else if (companyFilter !== 'all' && String(t.companyId) !== companyFilter) {
        return false;
      }
      if (onlyLowConfidence && !getTicketConfidenceMeta(t, lowConfThreshold).isLowConfidence) {
        return false;
      }
      if (q) {
        const hay = `${t.title} ${t.summary} ${t.companyName} ${t.detectedCompany || ''} ${t.chatName} ${t.senderName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    tickets,
    statusFilter,
    typeFilter,
    priorityFilter,
    companyFilter,
    onlyLowConfidence,
    lowConfThreshold,
    search,
  ]);

  const groupedByCompany = useMemo(() => {
    const map = new Map<
      string,
      { key: string; name: string; companyId: number | null; items: Ticket[]; highCount: number }
    >();

    for (const t of filteredTickets) {
      const key = t.companyId ? `company-${t.companyId}` : 'unassigned';
      const name = t.companyId ? t.companyName : 'Sin empresa asignada';
      if (!map.has(key)) {
        map.set(key, { key, name, companyId: t.companyId, items: [], highCount: 0 });
      }
      const entry = map.get(key)!;
      entry.items.push(t);
      if (t.priority === 'alta' && (t.status === 'nuevo' || t.status === 'en_progreso')) {
        entry.highCount += 1;
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      // Companies with high-priority items first, then unassigned last unless urgent
      if (b.highCount !== a.highCount) return b.highCount - a.highCount;
      if (a.companyId === null && b.companyId !== null) return 1;
      if (b.companyId === null && a.companyId !== null) return -1;
      return b.items.length - a.items.length;
    });
  }, [filteredTickets]);

  async function handleQuickCycleStatus(e: React.MouseEvent, ticket: Ticket) {
    e.stopPropagation();
    await api.updateTicket(ticket.id, { status: NEXT_STATUS[ticket.status] });
    onRefresh();
  }

  async function handleQuickNotATicket(e: React.MouseEvent, ticket: Ticket) {
    e.stopPropagation();
    await api.markNotATicket(ticket.id);
    setSelectedIds((prev) => prev.filter((id) => id !== ticket.id));
    onRefresh();
  }

  function handleToggleSelect(e: React.MouseEvent, ticketId: number) {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = prev.includes(ticketId)
        ? prev.filter((id) => id !== ticketId)
        : [...prev, ticketId];
      if (next.length === 0) {
        setPrimaryMergeId(null);
      } else if (!primaryMergeId || !next.includes(primaryMergeId)) {
        setPrimaryMergeId(next[0]);
      }
      return next;
    });
  }

  const selectedTickets = useMemo(
    () => tickets.filter((t) => selectedIds.includes(t.id)),
    [tickets, selectedIds]
  );

  async function handleMergeSelected() {
    if (selectedTickets.length < 2) return;
    const primary =
      primaryMergeId && selectedIds.includes(primaryMergeId)
        ? primaryMergeId
        : selectedTickets[0].id;
    const secondaries = selectedTickets.map((t) => t.id).filter((id) => id !== primary);
    setMerging(true);
    try {
      await api.mergeTickets(primary, secondaries);
      setSelectedIds([]);
      setPrimaryMergeId(null);
      onRefresh();
    } finally {
      setMerging(false);
    }
  }

  function renderTicketRow(t: Ticket) {
    const pStyle = PRIORITY_STYLE[t.priority];
    const sMeta = STATUS_META[t.status];
    const isSelected = selectedIds.includes(t.id);
    const conf = getTicketConfidenceMeta(t, lowConfThreshold);
    return (
      <div
        key={t.id}
        onClick={() => onSelectTicket(t.id)}
        className={`group flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 cursor-pointer transition border-b border-zinc-100 last:border-b-0 ${
          isSelected ? 'bg-emerald-50/60 hover:bg-emerald-50' : 'hover:bg-zinc-50'
        }`}
      >
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div
            onClick={(e) => handleToggleSelect(e, t.id)}
            className="pt-0.5 shrink-0"
            title="Seleccionar para fusionar con otro ticket"
          >
            <input
              type="checkbox"
              checked={isSelected}
              onChange={() => {}}
              className="h-4 w-4 rounded border-zinc-300 accent-emerald-600 cursor-pointer"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] font-medium text-zinc-400">#{t.id}</span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${pStyle.badge}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${pStyle.dot}`} />
                {pStyle.label}
              </span>

              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                  (TYPE_META[t.type] || TYPE_META.soporte).cls
                }`}
              >
                {(TYPE_META[t.type] || TYPE_META.soporte).label}
              </span>

              {conf.isLowConfidence && (
                <span
                  title={`Certeza por debajo del umbral (${conf.thresholdPct}%). Tipo: ${
                    conf.classPct ?? '?'
                  }% · Prioridad: ${conf.prioPct ?? '?'}%`}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900"
                >
                  <AlertTriangle className="h-3 w-3 text-amber-600" />
                  Certeza baja ({conf.lowestPct}%)
                </span>
              )}

              {!groupByCompany && (
                <span className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700">
                  <Building2 className="h-3 w-3 text-zinc-500" />
                  {t.companyId ? t.companyName : t.detectedCompany ? `¿${t.detectedCompany}?` : 'Sin asignar'}
                </span>
              )}

              <span className="inline-flex items-center gap-1 text-xs text-zinc-500">
                {t.isGroup ? (
                  <>
                    <Users className="h-3.5 w-3.5 text-zinc-400" />
                    <span className="truncate max-w-[160px]">{t.chatName}</span>
                    <span>·</span>
                    <span>{t.senderName}</span>
                  </>
                ) : (
                  <>
                    <MessageSquare className="h-3.5 w-3.5 text-zinc-400" />
                    <span>{t.senderName}</span>
                  </>
                )}
              </span>
            </div>

            <p className="text-sm font-semibold text-zinc-900 group-hover:text-emerald-700 transition">
              {t.title}
            </p>
            <p className="text-xs text-zinc-600 line-clamp-2 leading-relaxed">{t.summary}</p>
          </div>
        </div>

        <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            {t.status !== 'descartado' && (
              <button
                onClick={(e) => void handleQuickNotATicket(e, t)}
                title="Marcar como NO es un ticket y guardar para mejorar el filtro"
                className="inline-flex items-center gap-1 rounded-md border border-transparent px-2 py-1 text-[11px] font-medium text-zinc-400 hover:border-amber-200 hover:bg-amber-50 hover:text-amber-800 transition"
              >
                <Ban className="h-3.5 w-3.5" />
                <span className="hidden md:inline">No es ticket</span>
              </button>
            )}
            <button
              onClick={(e) => void handleQuickCycleStatus(e, t)}
              title="Haz clic para avanzar estado"
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition hover:opacity-80 ${sMeta.cls}`}
            >
              {t.status === 'resuelto' ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <CircleDot className="h-3.5 w-3.5" />
              )}
              {sMeta.label}
            </button>
          </div>

          <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
            <Clock className="h-3 w-3" />
            {formatRelativeTime(t.updatedAt)}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Missing API Key Banner */}
      {settings && !settings.hasGeminiApiKey && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Falta tu llave gratuita de Gemini API</p>
              <p className="text-xs text-amber-800">
                Los mensajes que entren se guardan en cola sin perderse, pero necesitas pegar tu{' '}
                <code className="font-mono">GEMINI_API_KEY</code> para clasificarlos automáticamente.
              </p>
            </div>
          </div>
          <button
            onClick={onGoToSettings}
            className="shrink-0 rounded-lg bg-amber-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-800 transition"
          >
            Configurar API Key
          </button>
        </div>
      )}

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3.5">
          <p className="text-xs font-medium text-zinc-500">Pendientes activos</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-zinc-900">{stats.totalOpen}</p>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            {stats.pendingQueue > 0 ? `${stats.pendingQueue} en cola de análisis` : 'Todo al día'}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3.5">
          <p className="text-xs font-medium text-zinc-500">Prioridad Alta</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-red-600">
            {stats.highPriorityOpen}
          </p>
          <p className="text-[11px] text-zinc-400 mt-0.5">Requieren atención inmediata</p>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3.5">
          <p className="text-xs font-medium text-zinc-500">Por tipo (abiertos)</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
            <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">
              {stats.bugsOpen} Bug
            </span>
            <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-800">
              {stats.soporteOpen} Soporte
            </span>
            <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">
              {stats.mejorasOpen} Mejora
            </span>
            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700">
              {stats.consultasOpen} Consulta
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3.5">
          <p className="text-xs font-medium text-zinc-500">Resueltos hoy</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-emerald-700">
            {stats.resolvedToday}
          </p>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            {stats.unassignedOpen > 0
              ? `${stats.unassignedOpen} sin empresa asignada`
              : 'Todas con empresa'}
          </p>
        </div>
      </div>

      {/* Filters & View Switcher */}
      <div className="rounded-xl border border-zinc-200 bg-white p-3.5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Status segmented control */}
          <div className="inline-flex rounded-lg bg-zinc-100 p-1 text-xs font-medium">
            {[
              { id: 'active', label: 'Activos' },
              { id: 'nuevo', label: 'Nuevos' },
              { id: 'en_progreso', label: 'En progreso' },
              { id: 'resuelto', label: 'Resueltos' },
              { id: 'all', label: 'Todos' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-md px-2.5 py-1 transition ${
                  statusFilter === tab.id
                    ? 'bg-white text-zinc-900 shadow-2xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Group toggle + Low-confidence quick filter */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setOnlyLowConfidence((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                onlyLowConfidence
                  ? 'border-amber-600 bg-amber-500 text-zinc-950'
                  : lowConfidenceActiveCount > 0
                    ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-500 hover:bg-zinc-100'
              }`}
              title={`Mostrar solo tickets con certeza menor a ${lowConfThreshold}%`}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Certeza baja
              {lowConfidenceActiveCount > 0 && (
                <span
                  className={`rounded-full px-1.5 text-[10px] ${
                    onlyLowConfidence
                      ? 'bg-zinc-950/15 text-zinc-950'
                      : 'bg-amber-200 text-amber-950'
                  }`}
                >
                  {lowConfidenceActiveCount}
                </span>
              )}
            </button>

            <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-xs font-medium">
            <button
              onClick={() => setGroupByCompany(true)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition ${
                groupByCompany
                  ? 'bg-zinc-900 text-white'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Por Empresa
            </button>
            <button
              onClick={() => setGroupByCompany(false)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition ${
                !groupByCompany
                  ? 'bg-zinc-900 text-white'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <ListFilter className="h-3.5 w-3.5" />
              Por Prioridad
            </button>
          </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar petición, cliente, grupo..."
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 pl-9 pr-3 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <select
            value={companyFilter}
            onChange={(e) => setCompanyFilter(e.target.value)}
            className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-sm text-zinc-800 focus:bg-white focus:border-emerald-600 focus:outline-none"
          >
            <option value="all">Todas las empresas</option>
            <option value="unassigned">Sin empresa asignada</option>
            {companies.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-sm text-zinc-800 focus:bg-white focus:border-emerald-600 focus:outline-none"
          >
            <option value="all">Todas las prioridades</option>
            <option value="alta">Prioridad Alta</option>
            <option value="media">Prioridad Media</option>
            <option value="baja">Prioridad Baja</option>
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-sm text-zinc-800 focus:bg-white focus:border-emerald-600 focus:outline-none"
          >
            <option value="all">Todos los tipos</option>
            <option value="bug">Solo Bugs</option>
            <option value="soporte">Solo Soporte</option>
            <option value="mejora">Solo Mejoras</option>
            <option value="consulta">Solo Consultas</option>
          </select>
        </div>
      </div>

      {/* Multi-Select Merge Action Bar */}
      {selectedTickets.length > 0 && (
        <div className="sticky top-[68px] z-20 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-950 px-4 py-3 text-white shadow-lg">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <GitMerge className="h-4 w-4 text-emerald-400" />
              {selectedTickets.length === 1
                ? '1 ticket seleccionado — marca al menos otro para fusionarlos'
                : `${selectedTickets.length} tickets seleccionados para fusionar`}
            </span>

            {selectedTickets.length >= 2 && (
              <div className="flex items-center gap-2">
                <span className="text-emerald-200">Conservar como principal:</span>
                <select
                  value={primaryMergeId ?? selectedTickets[0].id}
                  onChange={(e) => setPrimaryMergeId(Number(e.target.value))}
                  className="max-w-[260px] rounded-lg border border-emerald-700 bg-emerald-900 px-2.5 py-1 text-xs font-medium text-white focus:outline-none"
                >
                  {selectedTickets.map((st) => (
                    <option key={st.id} value={st.id}>
                      #{st.id} · {st.title.slice(0, 42)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {selectedTickets.length >= 2 && (
              <button
                disabled={merging}
                onClick={() => void handleMergeSelected()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50 transition"
              >
                <GitMerge className="h-3.5 w-3.5" />
                {merging ? 'Fusionando...' : 'Fusionar tickets'}
              </button>
            )}
            <button
              onClick={() => {
                setSelectedIds([]);
                setPrimaryMergeId(null);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-700 px-2.5 py-1.5 text-xs font-medium text-emerald-100 hover:bg-emerald-900 transition"
            >
              <X className="h-3.5 w-3.5" />
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Tickets Content */}
      {filteredTickets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 bg-white px-6 py-14 text-center">
          <p className="text-sm font-semibold text-zinc-800">
            No hay tickets que coincidan con estos filtros
          </p>
          <p className="mt-1 text-xs text-zinc-500 max-w-md mx-auto">
            Cuando te lleguen mensajes a tu WhatsApp (o cuando pruebes uno en el Simulador de
            Configuración), aparecerán aquí organizados por empresa y prioridad.
          </p>
        </div>
      ) : groupByCompany ? (
        <div className="space-y-4">
          {groupedByCompany.map((group) => (
            <section
              key={group.key}
              className="overflow-hidden rounded-xl border border-zinc-200 bg-white"
            >
              <header className="flex items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50/80 px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <Building2
                    className={`h-4 w-4 ${
                      group.companyId ? 'text-emerald-700' : 'text-amber-600'
                    }`}
                  />
                  <h3 className="text-sm font-semibold text-zinc-900">{group.name}</h3>
                  <span className="rounded-full bg-zinc-200/80 px-2 py-0.5 text-[11px] font-semibold text-zinc-700">
                    {group.items.length}
                  </span>
                </div>
                {group.highCount > 0 && (
                  <span className="rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                    {group.highCount} urgente{group.highCount > 1 ? 's' : ''}
                  </span>
                )}
              </header>
              <div>{group.items.map(renderTicketRow)}</div>
            </section>
          ))}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
          {filteredTickets.map(renderTicketRow)}
        </div>
      )}
    </div>
  );
}
