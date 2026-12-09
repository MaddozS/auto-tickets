import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FlaskConical,
  KeyRound,
  Save,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  getSupportedThinkingLevels,
  normalizeThinkingLevelForModel,
  type AppSettingsPublic,
  type ThinkingLevel,
} from '../../shared/types';
import { api } from '../api';

interface SettingsViewProps {
  settings: AppSettingsPublic | null;
  onRefresh: () => void;
  onGoToTickets: () => void;
}

const PRESETS = [
  {
    label: 'Urgente en grupo',
    isGroup: true,
    chatName: 'Soporte Acme Corp',
    senderName: 'Laura Méndez',
    senderPhone: '5215511223344',
    text: 'Hola equipo\nSe cayó el módulo de facturación en producción y tenemos 15 clientes esperando su CFDI\n¿Nos pueden ayudar urgente hoy por favor?',
  },
  {
    label: 'Consulta rápida',
    isGroup: false,
    chatName: '',
    senderName: 'Carlos Ruiz',
    senderPhone: '5215599887766',
    text: 'Oye, una pregunta rápida: ¿cuánto cuesta agregar 3 usuarios adicionales a la licencia mensual?',
  },
  {
    label: 'Saludo / ruido (se descarta)',
    isGroup: false,
    chatName: '',
    senderName: 'Ana López',
    senderPhone: '5215544332211',
    text: 'Ok perfecto, muchas gracias!! 👍',
  },
];

export function SettingsView({
  settings,
  onRefresh,
  onGoToTickets,
}: SettingsViewProps) {
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [geminiModel, setGeminiModel] = useState(settings?.geminiModel || 'gemini-decision-1');
  const [geminiThinkingLevel, setGeminiThinkingLevel] = useState<ThinkingLevel>(
    settings?.geminiThinkingLevel || 'low'
  );
  const [enableAiSummary, setEnableAiSummary] = useState(settings?.enableAiSummary ?? true);
  const [summaryModel, setSummaryModel] = useState(
    settings?.summaryModel || 'gemini-4-hydrogen'
  );
  const [summaryThinkingLevel, setSummaryThinkingLevel] = useState<ThinkingLevel>(
    settings?.summaryThinkingLevel || 'low'
  );
  const [summaryPrompt, setSummaryPrompt] = useState(settings?.summaryPrompt || '');
  const [lowConfidenceThreshold, setLowConfidenceThreshold] = useState(
    settings?.lowConfidenceThreshold ?? 70
  );
  const [debounceSeconds, setDebounceSeconds] = useState(settings?.debounceSeconds ?? 20);
  const [listenGroups, setListenGroups] = useState(settings?.listenGroups ?? true);
  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);

  // Simulator state
  const [simIsGroup, setSimIsGroup] = useState(true);
  const [simChatName, setSimChatName] = useState('Soporte Acme Corp');
  const [simSenderName, setSimSenderName] = useState('Laura Méndez');
  const [simSenderPhone, setSimSenderPhone] = useState('5215511223344');
  const [simText, setSimText] = useState(PRESETS[0].text);
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setGeminiModel(settings.geminiModel);
    setGeminiThinkingLevel(settings.geminiThinkingLevel);
    setEnableAiSummary(settings.enableAiSummary);
    setSummaryModel(settings.summaryModel);
    setSummaryThinkingLevel(settings.summaryThinkingLevel);
    setSummaryPrompt(settings.summaryPrompt);
    setLowConfidenceThreshold(settings.lowConfidenceThreshold ?? 70);
    setDebounceSeconds(settings.debounceSeconds);
    setListenGroups(settings.listenGroups);
  }, [settings]);

  const classifierThinkingMeta = getSupportedThinkingLevels(geminiModel);
  const summaryThinkingMeta = getSupportedThinkingLevels(summaryModel);

  const effectiveClassifierThinking = normalizeThinkingLevelForModel(
    geminiModel,
    geminiThinkingLevel
  );
  const effectiveSummaryThinking = normalizeThinkingLevelForModel(
    summaryModel,
    summaryThinkingLevel
  );

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedBanner(false);
    try {
      await api.updateSettings({
        ...(apiKeyInput.trim() ? { geminiApiKey: apiKeyInput.trim() } : {}),
        geminiModel: geminiModel.trim() || 'gemini-decision-1',
        geminiThinkingLevel: effectiveClassifierThinking,
        enableAiSummary,
        summaryModel: summaryModel.trim() || 'gemini-4-hydrogen',
        summaryThinkingLevel: effectiveSummaryThinking,
        summaryPrompt: summaryPrompt.trim(),
        lowConfidenceThreshold: Number(lowConfidenceThreshold) || 70,
        debounceSeconds: Number(debounceSeconds) || 20,
        listenGroups,
      });
      setApiKeyInput('');
      setSavedBanner(true);
      onRefresh();
    } finally {
      setSaving(false);
    }
  }

  async function handleSimulate(e: React.FormEvent) {
    e.preventDefault();
    const lines = simText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    setSimRunning(true);
    setSimResult(null);
    try {
      const res = await api.simulateMessage({
        isGroup: simIsGroup,
        chatName: simChatName,
        senderName: simSenderName,
        senderPhone: simSenderPhone,
        messages: lines,
      });
      const first = res.messages[0];
      if (!first) {
        setSimResult('Mensajes enviados.');
      } else if (first.status === 'processed' && first.ticketId) {
        setSimResult(`¡Listo! Se creó/actualizó el ticket #${first.ticketId}.`);
      } else if (first.status === 'ignored') {
        setSimResult(`Descartado como ruido (${first.errorMessage || 'sin acción requerida'}).`);
      } else if (first.status === 'failed') {
        setSimResult(`Error al clasificar: ${first.errorMessage || 'revisa tu API Key'}`);
      } else {
        setSimResult(`Estado: ${first.status}`);
      }
      onRefresh();
    } catch (err: unknown) {
      setSimResult(err instanceof Error ? err.message : 'Error al simular');
    } finally {
      setSimRunning(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Gemini & Processing Settings */}
      <section className="lg:col-span-6">
        <form
          onSubmit={handleSaveSettings}
          className="rounded-xl border border-zinc-200 bg-white p-6 space-y-5"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-100 text-zinc-800">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-900">Configuración de IA y Reglas</h2>
              <p className="text-xs text-zinc-500">
                Usa tu llave gratuita de Google AI Studio sin costo mensual.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-zinc-700 mb-1">
              Gemini API Key (Google AI Studio)
            </label>
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                settings?.hasGeminiApiKey
                  ? `Guardada (${settings.geminiApiKeyMasked}) — pega otra para reemplazar`
                  : 'AIzaSy...'
              }
              className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-zinc-500">
              Consíguela gratis en{' '}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-emerald-700 underline"
              >
                aistudio.google.com/apikey
              </a>
              . Al guardarla, los mensajes con error se reintentan solos.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-zinc-700 mb-1">
                Modelo de ruteo (Paso 1) y clasificación (Paso 3)
              </label>
              <input
                type="text"
                value={geminiModel}
                onChange={(e) => setGeminiModel(e.target.value)}
                placeholder="gemini-decision-1"
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm font-mono text-zinc-900 focus:border-emerald-600 focus:outline-none"
              />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {['gemini-decision-1', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.5-flash'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setGeminiModel(m)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-mono transition ${
                      geminiModel === m
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800 font-semibold'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-zinc-500">
                Paso 1: rutea a ticket abierto / ruido. Paso 3: clasifica tipo (bug, soporte,
                mejora, consulta) y prioridad sobre el ticket consolidado.
              </p>

              {!geminiModel.toLowerCase().includes('decision') && (
                <div className="mt-2.5">
                  <label className="block text-[11px] font-semibold text-zinc-700 mb-1">
                    Nivel de pensamiento (clasificador)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {classifierThinkingMeta.levels.map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setGeminiThinkingLevel(lvl)}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-mono transition ${
                          effectiveClassifierThinking === lvl
                            ? 'border-zinc-900 bg-zinc-900 text-white font-semibold'
                            : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'
                        }`}
                      >
                        {lvl}
                        {lvl === classifierThinkingMeta.defaultLevel ? ' (default)' : ''}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-700 mb-1">
                Agrupar mensajes seguidos (segundos)
              </label>
              <input
                type="number"
                min={3}
                max={120}
                value={debounceSeconds}
                onChange={(e) => setDebounceSeconds(Number(e.target.value))}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-zinc-500">
                Recomendado: 15–25s para juntar frases cortas.
              </p>

              <div className="mt-3">
                <label className="block text-xs font-semibold text-zinc-700 mb-1">
                  Alerta de baja certeza (%)
                </label>
                <input
                  type="number"
                  min={50}
                  max={95}
                  value={lowConfidenceThreshold}
                  onChange={(e) => setLowConfidenceThreshold(Number(e.target.value))}
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-zinc-500">
                  Marca el ticket con aviso si la IA clasificó debajo de este % (ej. 51% &lt; 70%).
                </p>
              </div>
            </div>
          </div>

          {/* Second stage: AI Title & Problem Description Synthesizer */}
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 space-y-3.5">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={enableAiSummary}
                onChange={(e) => setEnableAiSummary(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-emerald-600"
              />
              <div>
                <span className="block text-sm font-semibold text-zinc-900">
                  Paso 2 · Consolidar título y descripción con IA
                </span>
                <span className="block text-xs text-zinc-500">
                  Al crear un ticket, recibir un seguimiento o fusionar tickets, redacta un título
                  y descripción limpios con TODOS los mensajes antes de clasificar tipo y prioridad.
                </span>
              </div>
            </label>

            {enableAiSummary && (
              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    Modelo redactor (título y descripción)
                  </label>
                  <input
                    type="text"
                    value={summaryModel}
                    onChange={(e) => setSummaryModel(e.target.value)}
                    placeholder="gemini-3.5-flash-lite"
                    className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-mono text-zinc-900 focus:border-emerald-600 focus:outline-none"
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {[
                      'gemini-4-hydrogen',
                      'gemini-3.5-flash-lite',
                      'gemini-3.5-flash',
                      'gemini-3.1-flash-lite',
                      'gemini-flash-lite-latest',
                    ].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setSummaryModel(m)}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-mono transition ${
                          summaryModel === m
                            ? 'border-emerald-600 bg-emerald-50 text-emerald-800 font-semibold'
                            : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    Nivel de pensamiento (<code>thinking_level</code>)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {summaryThinkingMeta.levels.map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setSummaryThinkingLevel(lvl)}
                        className={`rounded-md border px-2.5 py-1 text-xs font-mono transition ${
                          effectiveSummaryThinking === lvl
                            ? 'border-zinc-900 bg-zinc-900 text-white font-semibold'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100'
                        }`}
                      >
                        {lvl}
                        {lvl === summaryThinkingMeta.defaultLevel ? ' (default)' : ''}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Para <code>gemini-4-hydrogen</code>: <strong>low</strong> (menor latencia/tokens),{' '}
                    <strong>medium</strong> (balanceado), <strong>high</strong> (default),{' '}
                    <strong>xhigh</strong> (máximo razonamiento). Los tokens de pensamiento cuentan
                    como tokens de salida.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    Instrucciones de estilo para título y descripción
                  </label>
                  <textarea
                    rows={3}
                    value={summaryPrompt}
                    onChange={(e) => setSummaryPrompt(e.target.value)}
                    placeholder="Ej. Redacta de forma ejecutiva indicando: problema reportado, impacto y qué acción requiere..."
                    className="w-full rounded-lg border border-zinc-300 bg-white p-2.5 text-xs text-zinc-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          <label className="flex items-start gap-3 rounded-lg border border-zinc-200 bg-zinc-50/70 p-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={listenGroups}
              onChange={(e) => setListenGroups(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-emerald-600"
            />
            <div>
              <span className="block text-sm font-medium text-zinc-900">
                Leer también grupos de WhatsApp
              </span>
              <span className="block text-xs text-zinc-500">
                Captura peticiones enviadas en grupos de clientes (puedes ignorar grupos específicos
                en la pestaña Empresas y Chats).
              </span>
            </div>
          </label>

          {savedBanner && (
            <div className="flex items-center gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Configuración guardada correctamente.
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 transition"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Guardando...' : 'Guardar configuración'}
          </button>
        </form>
      </section>

      {/* Right: Interactive Message Simulator */}
      <section className="lg:col-span-6">
        <form
          onSubmit={handleSimulate}
          className="rounded-xl border border-zinc-200 bg-white p-6 space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
              <FlaskConical className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-900">Simulador de WhatsApp</h2>
              <p className="text-xs text-zinc-500">
                Prueba cómo clasifica Gemini tus mensajes incluso antes de escanear el código QR.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                type="button"
                key={p.label}
                onClick={() => {
                  setSimIsGroup(p.isGroup);
                  setSimChatName(p.chatName);
                  setSimSenderName(p.senderName);
                  setSimSenderPhone(p.senderPhone);
                  setSimText(p.text);
                  setSimResult(null);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition"
              >
                <Sparkles className="h-3 w-3 text-emerald-600" />
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Remitente</label>
              <input
                type="text"
                value={simSenderName}
                onChange={(e) => setSimSenderName(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 px-3 py-1.5 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Teléfono</label>
              <input
                type="text"
                value={simSenderPhone}
                onChange={(e) => setSimSenderPhone(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-mono text-zinc-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 cursor-pointer">
              <input
                type="checkbox"
                checked={simIsGroup}
                onChange={(e) => setSimIsGroup(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-600"
              />
              Es un grupo de WhatsApp
            </label>
            {simIsGroup && (
              <input
                type="text"
                value={simChatName}
                onChange={(e) => setSimChatName(e.target.value)}
                placeholder="Nombre del grupo"
                className="flex-1 rounded-lg border border-zinc-300 px-3 py-1 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
              />
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 mb-1">
              Mensajes (cada línea simula un mensaje seguido en el mismo chat)
            </label>
            <textarea
              rows={4}
              value={simText}
              onChange={(e) => setSimText(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 p-3 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {simResult && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-800">
              <span>{simResult}</span>
              <button
                type="button"
                onClick={onGoToTickets}
                className="shrink-0 font-semibold text-emerald-700 hover:underline"
              >
                Ver tablero →
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={simRunning}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition"
          >
            <Send className="h-4 w-4" />
            {simRunning ? 'Analizando...' : 'Simular y clasificar ahora'}
          </button>
        </form>
      </section>
    </div>
  );
}
