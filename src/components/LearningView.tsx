import { useState } from 'react';
import {
  Ban,
  Filter,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { IgnoredExample } from '../../shared/types';
import { api, formatRelativeTime } from '../api';

interface LearningViewProps {
  examples: IgnoredExample[];
  onRefresh: () => void;
}

export function LearningView({ examples, onRefresh }: LearningViewProps) {
  const [sampleText, setSampleText] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!sampleText.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.addIgnoredExample({
        sampleText: sampleText.trim(),
        reason: reason.trim(),
      });
      setSampleText('');
      setReason('');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el ejemplo');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(ex: IgnoredExample) {
    await api.deleteIgnoredExample(ex.id);
    onRefresh();
  }

  const totalBlocked = examples.reduce((acc, ex) => acc + ex.matchCount, 0);
  const filtered = examples.filter((ex) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return `${ex.sampleText} ${ex.reason} ${ex.chatName}`.toLowerCase().includes(q);
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Explanation + Manual Add */}
      <section className="lg:col-span-5 space-y-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-900 text-white">
              <Filter className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-900">
                Repositorio "No es un ticket"
              </h2>
              <p className="text-xs text-zinc-500">
                Cada vez que descartas un falso positivo, el sistema aprende en dos niveles.
              </p>
            </div>
          </div>

          <div className="space-y-2 text-xs text-zinc-600 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
            <p className="flex items-start gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                <strong>1. Filtro local instantáneo (0 cuota):</strong> si entra un mensaje igual o
                muy similar a uno guardado, se descarta directo sin llamar a Gemini.
              </span>
            </p>
            <p className="flex items-start gap-2">
              <Sparkles className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                <strong>2. Mejora continua en Gemini:</strong> los ejemplos más recientes se envían
                como referencia negativa a <code>gemini-decision-1</code> para que reconozca el
                estilo de ruido de tu negocio.
              </span>
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2.5">
              <p className="text-[11px] font-medium text-zinc-500">Ejemplos guardados</p>
              <p className="text-xl font-bold text-zinc-900">{examples.length}</p>
            </div>
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2.5">
              <p className="text-[11px] font-medium text-zinc-500">Bloqueados local</p>
              <p className="text-xl font-bold text-emerald-700">{totalBlocked}</p>
            </div>
          </div>
        </div>

        <form
          onSubmit={handleAdd}
          className="rounded-xl border border-zinc-200 bg-white p-5 space-y-3"
        >
          <h3 className="text-sm font-semibold text-zinc-900">Agregar ejemplo manualmente</h3>
          <p className="text-xs text-zinc-500">
            Útil para avisos repetitivos, mensajes automáticos o frases comunes que nunca deben
            abrir un ticket.
          </p>

          <div>
            <label className="block text-xs font-medium text-zinc-700 mb-1">
              Texto del mensaje que NO es ticket
            </label>
            <textarea
              rows={3}
              required
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              placeholder="Ej. Gracias por tu pago, adjunto comprobante de transferencia bancaria"
              className="w-full rounded-lg border border-zinc-300 p-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 mb-1">
              Motivo (ayuda a Gemini a generalizar)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ej. Solo aviso informativo, no requiere acción mía"
              className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {error && <p className="text-xs text-red-600">{error}</p>}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 transition"
          >
            <Plus className="h-4 w-4" />
            {saving ? 'Guardando...' : 'Guardar en repositorio'}
          </button>
        </form>
      </section>

      {/* Right: Saved Repository Table */}
      <section className="lg:col-span-7">
        <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden">
          <div className="border-b border-zinc-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-zinc-900">
                Mensajes aprendidos como ruido ({filtered.length})
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Elimina cualquiera si notas que está filtrando algo que sí querías ver.
              </p>
            </div>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar ejemplo..."
              className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-sm text-zinc-900 focus:bg-white focus:border-emerald-600 focus:outline-none sm:w-48"
            />
          </div>

          {filtered.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Ban className="mx-auto h-8 w-8 text-zinc-300" />
              <p className="text-sm font-medium text-zinc-700">
                Aún no hay mensajes guardados en el repositorio
              </p>
              <p className="text-xs text-zinc-500 max-w-sm mx-auto">
                Cuando veas un ticket en el tablero que no debió haberse creado, pulsa{' '}
                <strong>"No es un ticket"</strong> y se guardará aquí automáticamente.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-zinc-100 max-h-[650px] overflow-y-auto">
              {filtered.map((ex) => (
                <li
                  key={ex.id}
                  className="flex items-start justify-between gap-3 px-4 py-3.5 hover:bg-zinc-50/70 transition"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm text-zinc-900 whitespace-pre-wrap leading-snug">
                      "{ex.sampleText}"
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                      {ex.reason && (
                        <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700">
                          {ex.reason}
                        </span>
                      )}
                      {ex.chatName && <span>Chat: {ex.chatName}</span>}
                      <span>· {formatRelativeTime(ex.createdAt)}</span>
                      {ex.matchCount > 0 && (
                        <span className="rounded-md bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-semibold text-emerald-700">
                          {ex.matchCount} similar{ex.matchCount > 1 ? 'es' : ''} filtrado
                          {ex.matchCount > 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => void handleDelete(ex)}
                    title="Quitar del repositorio"
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 transition shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
