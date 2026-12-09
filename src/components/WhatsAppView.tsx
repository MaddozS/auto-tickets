import { useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  LogOut,
  Power,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Users,
  WifiOff,
} from 'lucide-react';
import type { RawMessage, WhatsAppState } from '../../shared/types';
import { api, formatRelativeTime } from '../api';

interface WhatsAppViewProps {
  waState: WhatsAppState;
  messages: RawMessage[];
  onRefresh: () => void;
  onSelectTicket: (id: number) => void;
}

const MSG_STATUS_BADGE: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  processing: 'bg-blue-50 text-blue-700 border-blue-200',
  processed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  ignored: 'bg-zinc-100 text-zinc-500 border-zinc-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
};

const MSG_STATUS_LABEL: Record<string, string> = {
  pending: 'En cola',
  processing: 'Analizando',
  processed: 'Ticket creado',
  ignored: 'Ignorado / Ruido',
  failed: 'Error',
};

export function WhatsAppView({
  waState,
  messages,
  onRefresh,
  onSelectTicket,
}: WhatsAppViewProps) {
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [pairingPhone, setPairingPhone] = useState('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const failedCount = messages.filter((m) => m.status === 'failed').length;

  async function handleConnect() {
    setBusy(true);
    try {
      await api.connectWhatsApp();
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setBusy(true);
    try {
      await api.disconnectWhatsApp();
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (!confirm('¿Desvincular este teléfono? Tendrás que volver a escanear el código QR.')) {
      return;
    }
    setBusy(true);
    try {
      await api.logoutWhatsApp();
    } finally {
      setBusy(false);
    }
  }

  async function handleRequestPairingCode(e: React.FormEvent) {
    e.preventDefault();
    if (!pairingPhone.trim()) return;
    setPairingBusy(true);
    setPairingError(null);
    try {
      await api.requestPairingCode(pairingPhone.trim());
    } catch (err: unknown) {
      setPairingError(err instanceof Error ? err.message : 'No se pudo generar el código');
    } finally {
      setPairingBusy(false);
    }
  }

  async function handleRetryFailed() {
    setRetrying(true);
    try {
      await api.retryFailedMessages();
      onRefresh();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Connection & QR Card */}
      <section className="lg:col-span-5 space-y-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                <Smartphone className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-zinc-900">Conexión WhatsApp</h2>
                <p className="text-xs text-zinc-500">Dispositivo vinculado · Solo lectura</p>
              </div>
            </div>
          </div>

          {/* Status display */}
          <div className="mt-5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-5 text-center">
            {waState.status === 'connected' && (
              <div className="space-y-2">
                <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
                <p className="text-sm font-semibold text-zinc-900">WhatsApp conectado</p>
                <p className="text-xs text-zinc-600">
                  {waState.userName ? `${waState.userName} · ` : ''}
                  {waState.phoneNumber ? `+${waState.phoneNumber}` : 'Sesión activa'}
                </p>
                <p className="text-[11px] text-zinc-500 pt-1">
                  Escuchando chats individuales y grupos en segundo plano. Tu app del teléfono sigue
                  funcionando normalmente.
                </p>
              </div>
            )}

            {waState.status === 'qr' && (
              <div className="space-y-3">
                <p className="text-sm font-semibold text-zinc-900">
                  Escanea este QR con tu WhatsApp de empresa
                </p>
                {waState.qrDataUrl ? (
                  <img
                    src={waState.qrDataUrl}
                    alt="Código QR de WhatsApp"
                    className="mx-auto h-56 w-56 rounded-xl border border-zinc-200 bg-white p-2 shadow-xs"
                  />
                ) : (
                  <div className="mx-auto flex h-56 w-56 items-center justify-center rounded-xl border border-zinc-200 bg-white">
                    <Loader2 className="h-6 w-6 animate-spin text-zinc-400" />
                  </div>
                )}
                <ol className="text-left text-xs text-zinc-600 space-y-1 max-w-xs mx-auto pt-1">
                  <li>1. Abre WhatsApp / WhatsApp Business en tu teléfono</li>
                  <li>2. Ve a <strong>Ajustes → Dispositivos vinculados</strong></li>
                  <li>3. Toca <strong>Vincular un dispositivo</strong> y apunta al QR</li>
                </ol>
              </div>
            )}

            {waState.status === 'connecting' && (
              <div className="space-y-2 py-6">
                <Loader2 className="mx-auto h-8 w-8 animate-spin text-emerald-600" />
                <p className="text-sm font-medium text-zinc-800">Conectando con WhatsApp...</p>
                <p className="text-xs text-zinc-500">Generando sesión o reconectando.</p>
              </div>
            )}

            {(waState.status === 'disconnected' || waState.status === 'logged_out') && (
              <div className="space-y-2 py-6">
                <WifiOff className="mx-auto h-9 w-9 text-zinc-400" />
                <p className="text-sm font-semibold text-zinc-800">
                  {waState.status === 'logged_out' ? 'Sesión cerrada' : 'Desconectado'}
                </p>
                <p className="text-xs text-zinc-500 max-w-xs mx-auto">
                  Pulsa el botón para generar el código QR y vincular el teléfono de tu empresa.
                </p>
              </div>
            )}

            {waState.lastError && (
              <p className="mt-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                {waState.lastError}
              </p>
            )}
          </div>

          {/* Action Buttons */}
          <div className="mt-4 flex flex-wrap gap-2">
            {waState.status === 'disconnected' || waState.status === 'logged_out' ? (
              <button
                disabled={busy}
                onClick={() => void handleConnect()}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition"
              >
                <QrCode className="h-4 w-4" />
                Conectar WhatsApp
              </button>
            ) : (
              <>
                <button
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3.5 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 transition"
                >
                  <Power className="h-3.5 w-3.5" />
                  Pausar conexión
                </button>
                <button
                  disabled={busy}
                  onClick={() => void handleLogout()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 transition"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Desvincular
                </button>
              </>
            )}
          </div>

          {/* Alternative: 8-digit Pairing Code */}
          {waState.status !== 'connected' && (
            <form
              onSubmit={handleRequestPairingCode}
              className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 space-y-2.5"
            >
              <p className="text-xs font-semibold text-zinc-800">
                ¿El QR no vincula? Usa código de 8 dígitos
              </p>
              <p className="text-[11px] text-zinc-500">
                En tu teléfono: <em>Dispositivos vinculados → Vincular un dispositivo → Vincular con el número de teléfono</em>.
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={pairingPhone}
                  onChange={(e) => setPairingPhone(e.target.value)}
                  placeholder="Ej. 5215512345678 (código país + número)"
                  className="flex-1 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-mono text-zinc-900 focus:border-emerald-600 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={pairingBusy}
                  className="shrink-0 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 transition"
                >
                  {pairingBusy ? 'Generando...' : 'Pedir código'}
                </button>
              </div>
              {waState.pairingCode && (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-center">
                  <p className="text-[11px] text-emerald-800">Ingresa este código en tu WhatsApp:</p>
                  <p className="mt-0.5 text-xl font-bold font-mono tracking-widest text-emerald-900">
                    {waState.pairingCode}
                  </p>
                </div>
              )}
              {pairingError && <p className="text-[11px] text-red-600">{pairingError}</p>}
            </form>
          )}

          <div className="mt-4 flex items-start gap-2 rounded-lg bg-zinc-50 border border-zinc-200/80 p-3 text-[11px] text-zinc-600">
            <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
            <span>
              <strong>Modo seguro de solo lectura:</strong> este sistema nunca envía respuestas
              automáticas ni spam desde tu número; únicamente lee mensajes entrantes y guarda tu
              sesión localmente en esta Mac.
            </span>
          </div>
        </div>
      </section>

      {/* Right: Raw Incoming Messages / Queue Log */}
      <section className="lg:col-span-7">
        <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden">
          <div className="border-b border-zinc-200 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-zinc-900">
                Registro reciente de mensajes ({messages.length})
              </h2>
              <p className="text-xs text-zinc-500">
                Historial de lo que ha entrado, qué descartó el pre-filtro y qué creó ticket.
              </p>
            </div>
            {failedCount > 0 && (
              <button
                disabled={retrying}
                onClick={() => void handleRetryFailed()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${retrying ? 'animate-spin' : ''}`} />
                Reintentar {failedCount} con error
              </button>
            )}
          </div>

          {messages.length === 0 ? (
            <div className="p-10 text-center text-xs text-zinc-500">
              Aún no han llegado mensajes.
            </div>
          ) : (
            <ul className="divide-y divide-zinc-100 max-h-[600px] overflow-y-auto">
              {messages.map((m) => (
                <li key={m.id} className="px-4 py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {m.isGroup && <Users className="h-3.5 w-3.5 text-emerald-600 shrink-0" />}
                      <span className="font-semibold text-zinc-900 truncate">
                        {m.isGroup ? `${m.chatName} · ${m.senderName}` : m.senderName}
                      </span>
                      <span className="text-zinc-400">· {formatRelativeTime(m.receivedAt)}</span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {m.ticketId && (
                        <button
                          onClick={() => onSelectTicket(m.ticketId!)}
                          className="font-mono text-[11px] font-semibold text-emerald-700 hover:underline"
                        >
                          Ver #{m.ticketId}
                        </button>
                      )}
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                          MSG_STATUS_BADGE[m.status] || 'bg-zinc-100 text-zinc-600'
                        }`}
                      >
                        {MSG_STATUS_LABEL[m.status] || m.status}
                      </span>
                    </div>
                  </div>
                  <p className="text-zinc-700 whitespace-pre-wrap">{m.body}</p>
                  {m.errorMessage && (
                    <p
                      className={`text-[11px] ${
                        m.status === 'failed' ? 'text-red-600' : 'text-zinc-400'
                      }`}
                    >
                      {m.errorMessage}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
