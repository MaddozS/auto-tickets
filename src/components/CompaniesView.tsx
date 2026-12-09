import { useState } from 'react';
import {
  Building2,
  EyeOff,
  MessageSquare,
  Plus,
  Trash2,
  Users,
} from 'lucide-react';
import type { Company, SourceMapping, TicketPriority } from '../../shared/types';
import { api, formatRelativeTime } from '../api';

interface CompaniesViewProps {
  companies: Company[];
  sources: SourceMapping[];
  onRefresh: () => void;
}

export function CompaniesView({ companies, sources, onRefresh }: CompaniesViewProps) {
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [defaultPriority, setDefaultPriority] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourceSearch, setSourceSearch] = useState('');

  async function handleCreateCompany(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await api.createCompany({
        name: name.trim(),
        notes: notes.trim(),
        defaultPriority: (defaultPriority || null) as TicketPriority | null,
      });
      setName('');
      setNotes('');
      setDefaultPriority('');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error al crear empresa');
    } finally {
      setCreating(false);
    }
  }

  async function handleDeleteCompany(company: Company) {
    if (!confirm(`¿Eliminar la empresa "${company.name}"? Sus tickets quedarán "Sin asignar".`)) {
      return;
    }
    await api.deleteCompany(company.id);
    onRefresh();
  }

  async function handleAssignSource(source: SourceMapping, companyIdStr: string) {
    const companyId = companyIdStr ? Number(companyIdStr) : null;
    await api.updateSource(source.id, {
      companyId,
      applyToExistingTickets: companyId !== null,
    });
    onRefresh();
  }

  async function handleToggleIgnored(source: SourceMapping) {
    await api.updateSource(source.id, { ignored: !source.ignored });
    onRefresh();
  }

  const filteredSources = sources.filter((s) => {
    const q = sourceSearch.trim().toLowerCase();
    if (!q) return true;
    return `${s.displayName} ${s.phone || ''} ${s.jid} ${s.companyName || ''}`
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Companies Catalog */}
      <section className="lg:col-span-5 space-y-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-5">
          <h2 className="text-base font-semibold text-zinc-900">Empresas / Clientes</h2>
          <p className="text-xs text-zinc-500 mt-0.5">
            Da de alta tus empresas para agrupar automáticamente los tickets que lleguen de sus
            contactos o grupos.
          </p>

          <form onSubmit={handleCreateCompany} className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Nombre de la empresa
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ej. Constructora Norte SA"
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Contexto para la IA (opcional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ej. Cliente VIP, todo lo de facturación es prioridad alta"
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Prioridad sugerida (opcional)
              </label>
              <select
                value={defaultPriority}
                onChange={(e) => setDefaultPriority(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
              >
                <option value="">Según el mensaje (automático)</option>
                <option value="alta">Alta (Cliente VIP)</option>
                <option value="media">Media</option>
                <option value="baja">Baja</option>
              </select>
            </div>

            {error && <p className="text-xs text-red-600">{error}</p>}

            <button
              type="submit"
              disabled={creating}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 transition"
            >
              <Plus className="h-4 w-4" />
              {creating ? 'Guardando...' : 'Agregar empresa'}
            </button>
          </form>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden">
          <div className="border-b border-zinc-200 bg-zinc-50/70 px-4 py-2.5 text-xs font-semibold text-zinc-600">
            Registradas ({companies.length})
          </div>
          {companies.length === 0 ? (
            <p className="p-5 text-xs text-zinc-500 text-center">
              Aún no hay empresas registradas.
            </p>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {companies.map((c) => (
                <li key={c.id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-emerald-700 shrink-0" />
                      <span className="text-sm font-semibold text-zinc-900 truncate">
                        {c.name}
                      </span>
                    </div>
                    {c.notes && (
                      <p className="mt-0.5 text-xs text-zinc-500">{c.notes}</p>
                    )}
                    <p className="mt-1 text-[11px] text-zinc-400">
                      {c.openTicketsCount ?? 0} tickets abiertos · {c.sourcesCount ?? 0} chats
                      vinculados
                    </p>
                  </div>
                  <button
                    onClick={() => void handleDeleteCompany(c)}
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 transition"
                    title="Eliminar empresa"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Right: Detected WhatsApp Groups & Contacts */}
      <section className="lg:col-span-7">
        <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden">
          <div className="border-b border-zinc-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-zinc-900">
                Grupos y Contactos de WhatsApp detectados
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Asigna cada grupo o contacto a su empresa. También puedes ignorar chats personales o
                spam.
              </p>
            </div>
            <input
              type="text"
              value={sourceSearch}
              onChange={(e) => setSourceSearch(e.target.value)}
              placeholder="Filtrar chat..."
              className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-sm text-zinc-900 focus:bg-white focus:border-emerald-600 focus:outline-none sm:w-48"
            />
          </div>

          {filteredSources.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500">
              Todavía no se ha detectado ningún chat o grupo. Aparecerán aquí automáticamente en
              cuanto entren mensajes (o al usar el simulador).
            </div>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {filteredSources.map((s) => (
                <li
                  key={s.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 ${
                    s.ignored ? 'bg-zinc-50/80 opacity-65' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      {s.isGroup ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          <Users className="h-3 w-3" />
                          Grupo
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-600">
                          <MessageSquare className="h-3 w-3" />
                          Chat
                        </span>
                      )}
                      <span className="text-sm font-semibold text-zinc-900 truncate">
                        {s.displayName}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-zinc-400 font-mono truncate">
                      {s.phone ? `+${s.phone}` : s.jid} · visto {formatRelativeTime(s.lastSeenAt)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <select
                      value={s.companyId ?? ''}
                      disabled={s.ignored}
                      onChange={(e) => void handleAssignSource(s, e.target.value)}
                      className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800 focus:border-emerald-600 focus:outline-none disabled:opacity-50"
                    >
                      <option value="">Sin empresa</option>
                      {companies.map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {c.name}
                        </option>
                      ))}
                    </select>

                    <button
                      onClick={() => void handleToggleIgnored(s)}
                      title={s.ignored ? 'Dejar de ignorar chat' : 'Ignorar este chat (no crear tickets)'}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        s.ignored
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100'
                      }`}
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                      {s.ignored ? 'Ignorado' : 'Ignorar'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
