import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import {
  getSupportedThinkingLevels,
  normalizeThinkingLevelForModel,
  type Company,
  type IgnoredExample,
  type RawMessage,
  type ThinkingBenchmarkItem,
  type ThinkingLevel,
  type Ticket,
  type TicketPriority,
  type TicketType,
} from '../shared/types.js';
import {
  getInternalSettings,
  incrementIgnoredExampleMatch,
  listIgnoredExamples,
  normalizeTextForMatching,
  type DedupeCandidateTicket,
} from './db.js';

export type RoutingAction = 'append_ticket' | 'create_ticket' | 'ignore';

export interface RoutingResult {
  action: RoutingAction;
  existingTicketId: number | null;
  detectedCompany: string | null;
  draftTitle: string;
  draftSummary: string;
  routingReasoning: string;
  usedAi: boolean;
}

export interface TicketClassificationResult {
  type: TicketType;
  priority: TicketPriority;
  classificationConfidence: number | null;
  priorityConfidence: number | null;
  reasoning: string;
}

export class MissingApiKeyError extends Error {
  constructor() {
    super('Falta configurar tu GEMINI_API_KEY en la pestaña de Configuración.');
    this.name = 'MissingApiKeyError';
  }
}

export class RetryableAiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableAiError';
  }
}

const NOISE_TOKENS = new Set([
  'hola', 'holaa', 'holaaa', 'hey', 'hi', 'hello', 'saludos',
  'buen', 'buenos', 'buenas', 'dia', 'dias', 'días', 'tarde', 'tardes', 'noche', 'noches',
  'ok', 'okay', 'okey', 'va', 'vale', 'sale', 'listo', 'perfecto', 'excelente', 'genial',
  'super', 'súper', 'claro', 'enterado', 'enterada', 'recibido', 'entendido', 'entendida',
  'hecho', 'bien', 'bueno', 'si', 'sí', 'no', 'sip', 'nop', 'dale', 'sisi', 'okis',
  'gracias', 'muchas', 'mil', 'te', 'agradezco', 'de', 'nada', 'por', 'un', 'placer',
  'con', 'gusto', 'igualmente', 'bendiciones', 'acuerdo', 'jaja', 'jajaja', 'jajajaja',
  'jeje', 'jejeje', 'jiji', 'lol', 'xd', 'bro', 'amigo', 'amiga', 'equipo',
]);

function isTrivialNoiseText(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return true;
  if (cleaned.length > 65) return false;
  if (cleaned.includes('?') || cleaned.includes('¿')) return false;

  const withoutEmoji = cleaned
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, ' ')
    .replace(/[.,!¡;:\-_"'()]/g, ' ')
    .trim()
    .toLowerCase();

  if (!withoutEmoji) return true;

  const words = withoutEmoji.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => NOISE_TOKENS.has(w) || /^(ja|je|ji){2,}$/i.test(w));
}

export function isBatchTrivialNoise(messages: RawMessage[]): boolean {
  const hasMedia = messages.some(
    (m) => m.mediaType === 'audio' || m.mediaType === 'image' || m.mediaType === 'document'
  );
  if (hasMedia) return false;
  return messages.every((m) => isTrivialNoiseText(m.body));
}

function tokenJaccardSimilarity(a: string, b: string): number {
  const tokensA = new Set(a.split(' ').filter((w) => w.length >= 2));
  const tokensB = new Set(b.split(' ').filter((w) => w.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export function findMatchingIgnoredExample(
  messages: RawMessage[],
  examples: IgnoredExample[]
): IgnoredExample | null {
  if (examples.length === 0) return null;
  const hasMedia = messages.some(
    (m) => m.mediaType === 'audio' || m.mediaType === 'image' || m.mediaType === 'document'
  );
  if (hasMedia) return null;

  const candidate = normalizeTextForMatching(messages.map((m) => m.body).join(' '));
  if (!candidate) return null;

  for (const ex of examples) {
    if (ex.normalizedText === candidate) {
      return ex;
    }
    if (
      candidate.length >= 18 &&
      ex.normalizedText.length >= 18 &&
      tokenJaccardSimilarity(candidate, ex.normalizedText) >= 0.8
    ) {
      return ex;
    }
  }
  return null;
}

export function findLexicallySimilarCandidate(
  messages: RawMessage[],
  candidates: DedupeCandidateTicket[]
): DedupeCandidateTicket | null {
  if (candidates.length === 0) return null;
  const candidateText = normalizeTextForMatching(
    messages
      .map((m) => m.body)
      .filter((b) => b && !isTrivialNoiseText(b))
      .join(' ')
  );
  if (candidateText.length < 12) return null;

  const ordered = [
    ...candidates.filter((c) => c.matchTier === 'same_person'),
    ...candidates.filter((c) => c.matchTier === 'same_company'),
  ];

  let best: { item: DedupeCandidateTicket; score: number } | null = null;

  for (const item of ordered) {
    const threshold = item.matchTier === 'same_person' ? 0.55 : 0.7;
    const ticketText = normalizeTextForMatching(`${item.ticket.title} ${item.ticket.summary}`);
    if (!ticketText) continue;

    const score = tokenJaccardSimilarity(candidateText, ticketText);
    if (score >= threshold) {
      if (
        !best ||
        (item.matchTier === 'same_person' && best.item.matchTier !== 'same_person') ||
        score > best.score
      ) {
        best = { item, score };
      }
    }
  }

  return best?.item ?? null;
}

function formatIgnoredExamplesBlock(examples: IgnoredExample[]): string {
  if (examples.length === 0) return '';
  const items = examples.slice(0, 20).map((ex) => {
    const snippet = ex.sampleText.replace(/\s+/g, ' ').slice(0, 140);
    const reasonPart = ex.reason ? ` — Motivo: ${ex.reason}` : '';
    return `- "${snippet}"${reasonPart}`;
  });
  return `\n\nEjemplos reales que el dueño marcó como NO SON TICKETS (clasifícalos como "ruido" si el mensaje actual es igual o del mismo tipo/intención):\n${items.join('\n')}`;
}

function buildSmartTitleFromMessages(messages: RawMessage[]): string {
  const substantive = messages
    .map((m) => m.body.trim())
    .filter(
      (b) => b && !isTrivialNoiseText(b) && b !== '(Nota de voz)' && b !== '(Imagen adjunta)'
    );

  if (substantive.length > 0) {
    const firstLine = substantive[0].replace(/\s+/g, ' ').trim();
    if (firstLine.length <= 75) return firstLine;
    return `${firstLine.slice(0, 72).trimEnd()}...`;
  }

  const hasAudio = messages.some((m) => m.mediaType === 'audio');
  const hasImage = messages.some((m) => m.mediaType === 'image');
  const sender = messages[0]?.senderName || 'Cliente';

  if (hasAudio) return `Nota de voz de ${sender}`;
  if (hasImage) return `Imagen adjunta de ${sender}`;
  return `Mensaje de ${sender}`;
}

function buildSummaryFromMessages(messages: RawMessage[]): string {
  const first = messages[0];
  const meaningful = messages.filter(
    (m) => m.mediaType !== 'text' || !isTrivialNoiseText(m.body)
  );
  const source = meaningful.length > 0 ? meaningful : messages;

  if (first?.isGroup) {
    return source.map((m) => `${m.senderName}: ${m.body}`).join('\n');
  }
  return source.map((m) => m.body).join('\n');
}

function isRetryableHttpOrMessage(status: number | undefined, msg: string): boolean {
  if (status === 429 || status === 503 || status === 502 || status === 500) return true;
  if (status && status >= 400 && status < 500) return false;
  return /\b(429|quota|rate[\s_-]?limit|resource_exhausted|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND)\b/i.test(
    msg
  );
}

interface DecisionChoiceAnswer {
  type: 'choice';
  choice: string;
  probabilities?: Record<string, number>;
  confidence?: number;
}

interface DecisionsApiResponse {
  answers?: Record<string, DecisionChoiceAnswer>;
  error?: { code?: number; message?: string };
}

type MultimodalBlock =
  | { type: 'text'; text: string }
  | { type: 'audio' | 'image'; data: string; mime_type: string };

function buildMediaBlocks(messages: RawMessage[], maxFiles = 4, maxBytes = 6 * 1024 * 1024): MultimodalBlock[] {
  const blocks: MultimodalBlock[] = [];
  const mediaMessages = messages
    .filter(
      (m) =>
        m.mediaPath &&
        m.mediaMime &&
        (m.mediaType === 'audio' || m.mediaType === 'image') &&
        fs.existsSync(m.mediaPath)
    )
    .slice(-maxFiles);

  for (const m of mediaMessages) {
    try {
      const stat = fs.statSync(m.mediaPath!);
      const cleanMime = m.mediaMime!.split(';')[0].trim().toLowerCase();
      if (stat.size > 0 && stat.size <= maxBytes && cleanMime !== 'application/octet-stream') {
        blocks.push({
          type: m.mediaType as 'audio' | 'image',
          data: fs.readFileSync(m.mediaPath!).toString('base64'),
          mime_type: cleanMime,
        });
      }
    } catch {
      // Ignore unreadable media
    }
  }
  return blocks;
}

async function callDecisionsApi(params: {
  apiKey: string;
  model: string;
  inputBlocks: MultimodalBlock[];
  questions: Record<
    string,
    { type: 'choice'; instructions: string; criteria: Record<string, string> }
  >;
}): Promise<DecisionsApiResponse> {
  const { apiKey, model, inputBlocks, questions } = params;
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/decisions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      model,
      input:
        inputBlocks.length === 1 && inputBlocks[0].type === 'text'
          ? inputBlocks[0].text
          : inputBlocks,
      questions,
    }),
  });

  const rawBody = await res.text();
  if (!res.ok) {
    if (isRetryableHttpOrMessage(res.status, rawBody)) {
      throw new RetryableAiError(
        `Límite temporal o error de red con Gemini Decisions API (HTTP ${res.status}). Se reintentará automáticamente.`
      );
    }
    throw new Error(`Error Gemini Decisions API (HTTP ${res.status}): ${rawBody.slice(0, 220)}`);
  }

  return JSON.parse(rawBody) as DecisionsApiResponse;
}

// ============================================================================
// STEP 1: ROUTE & FILTER (Related open ticket vs New ticket vs Noise)
// Does NOT assign ticket type or priority yet — only decides routing & noise.
// ============================================================================

export async function routeIncomingBatch(params: {
  messages: RawMessage[];
  mappedCompany: Company | null;
  allCompanies: Company[];
  candidateTickets: DedupeCandidateTicket[];
}): Promise<RoutingResult> {
  const { messages, mappedCompany, allCompanies, candidateTickets } = params;

  // 1. Free deterministic pre-filter (greetings, "ok", "gracias", emojis only)
  if (isBatchTrivialNoise(messages)) {
    return {
      action: 'ignore',
      existingTicketId: null,
      detectedCompany: mappedCompany?.name ?? null,
      draftTitle: '',
      draftSummary: '',
      routingReasoning: 'Descartado automáticamente por pre-filtro local (sin gasto de IA).',
      usedAi: false,
    };
  }

  // 2. Check owner-marked "Not a ticket" repository (0 AI cost for exact/near matches)
  const ignoredExamples = listIgnoredExamples(100);
  const localMatch = findMatchingIgnoredExample(messages, ignoredExamples);
  if (localMatch) {
    incrementIgnoredExampleMatch(localMatch.id);
    return {
      action: 'ignore',
      existingTicketId: null,
      detectedCompany: mappedCompany?.name ?? null,
      draftTitle: '',
      draftSummary: '',
      routingReasoning: `Descartado automáticamente por similitud con ejemplo guardado #${localMatch.id}${
        localMatch.reason ? ` (${localMatch.reason})` : ''
      }.`,
      usedAi: false,
    };
  }

  const settings = getInternalSettings();
  if (!settings.geminiApiKey) {
    throw new MissingApiKeyError();
  }

  const first = messages[0];
  const chatContext = first.isGroup
    ? `Grupo de WhatsApp: "${first.chatName}"`
    : `Chat privado con: "${first.senderName}" (${first.senderPhone || first.chatJid})`;

  const companyContext = mappedCompany
    ? `Empresa asignada: "${mappedCompany.name}".${
        mappedCompany.notes ? ` Notas: ${mappedCompany.notes}.` : ''
      }`
    : 'Sin empresa asignada todavía.';

  const transcript = messages
    .map((m) => {
      const time = new Date(m.receivedAt).toLocaleTimeString('es-MX', {
        hour: '2-digit',
        minute: '2-digit',
      });
      const mediaTag = m.mediaType !== 'text' ? `[${m.mediaType.toUpperCase()}] ` : '';
      return `[${time}] ${m.senderName || 'Usuario'}: ${mediaTag}${m.body || '(archivo adjunto)'}`;
    })
    .join('\n');

  const examplesBlock = formatIgnoredExamplesBlock(ignoredExamples);
  const inputBlocks: MultimodalBlock[] = [
    {
      type: 'text',
      text: `Contexto del chat:\n${chatContext}\n${companyContext}${examplesBlock}\n\nMensajes recibidos:\n${transcript}`,
    },
    ...buildMediaBlocks(messages, 4, 8 * 1024 * 1024),
  ];

  // Use Decisions API (`gemini-decision-1`) or Interactions API if user configured a generative router
  if (settings.geminiModel.toLowerCase().includes('decision')) {
    const questions: Record<
      string,
      { type: 'choice'; instructions: string; criteria: Record<string, string> }
    > = {
      is_actionable: {
        type: 'choice',
        instructions:
          'Decide si este bloque de mensajes de WhatsApp requiere registro en un sistema de tickets de soporte/operación o si es ruido/conversación sin acción.',
        criteria: {
          ticket:
            'El mensaje reporta un problema/error, pide soporte/cambio/revisión, solicita una mejora, hace una consulta técnica/comercial real o da seguimiento/evidencia a un ticket.',
          ruido:
            'Saludos, agradecimientos, confirmaciones breves, conversación casual entre terceros en un grupo que no pide ni pregunta nada accionable, o mensajes equivalentes a los ejemplos marcados por el dueño como NO SON TICKETS.',
        },
      },
    };

    if (candidateTickets.length > 0) {
      const ticketCriteria: Record<string, string> = {
        ninguno:
          'No corresponde a ninguno de los tickets abiertos listados; es un tema distinto o independiente.',
      };
      for (const c of candidateTickets) {
        const t = c.ticket;
        const tierTag =
          c.matchTier === 'same_person'
            ? '[PRIORIDAD 1 · MISMA PERSONA/CHAT]'
            : '[PRIORIDAD 2 · MISMA EMPRESA]';
        ticketCriteria[`ticket_${t.id}`] =
          `${tierTag} Ticket abierto #${t.id} de ${t.senderName} (${t.companyName}): "${t.title}" — ${t.summary.slice(0, 160)}. Elige este si el mensaje nuevo trata del mismo problema, añade evidencia/capturas o da seguimiento al mismo caso.`;
      }
      questions.existing_ticket = {
        type: 'choice',
        instructions:
          'Compara el mensaje con los tickets abiertos para saber si está relacionado a uno existente. Prioriza primero tickets de la MISMA PERSONA y luego de la MISMA EMPRESA.',
        criteria: ticketCriteria,
      };
    }

    if (!mappedCompany && allCompanies.length > 0 && allCompanies.length <= 200) {
      const companyCriteria: Record<string, string> = {
        ninguna: 'No corresponde claramente a ninguna de las empresas listadas.',
      };
      for (const c of allCompanies) {
        companyCriteria[`company_${c.id}`] =
          `El mensaje, remitente o nombre del grupo corresponde a "${c.name}"${c.notes ? ` (${c.notes})` : ''}.`;
      }
      questions.company = {
        type: 'choice',
        instructions: '¿A cuál empresa registrada corresponde este chat o mensaje?',
        criteria: companyCriteria,
      };
    }

    const parsed = await callDecisionsApi({
      apiKey: settings.geminiApiKey,
      model: settings.geminiModel,
      inputBlocks,
      questions,
    });

    const ticketAns = parsed.answers?.existing_ticket;
    const actionAns = parsed.answers?.is_actionable;
    const compAns = parsed.answers?.company;

    // 1. Check if it routes into an existing open ticket FIRST (even short follow-up replies!)
    let existingTicketId: number | null = null;
    let routeNote = '';
    if (ticketAns?.choice && ticketAns.choice.startsWith('ticket_')) {
      const conf = ticketAns.confidence ?? 0;
      const idNum = Number(ticketAns.choice.replace('ticket_', ''));
      const matched = candidateTickets.find((c) => c.ticket.id === idNum);
      const minConf = matched?.matchTier === 'same_person' ? 0.58 : 0.72;
      if (matched && conf >= minConf) {
        existingTicketId = idNum;
        routeNote = `Ruteado a ticket #${idNum} (${
          matched.matchTier === 'same_person' ? 'misma persona' : 'misma empresa'
        }, ${Math.round(conf * 100)}%)`;
      }
    }

    // Resolve company guess
    let detectedCompany: string | null = mappedCompany?.name ?? null;
    if (!detectedCompany && compAns?.choice && compAns.choice.startsWith('company_')) {
      const conf = compAns.confidence ?? 0;
      const compId = Number(compAns.choice.replace('company_', ''));
      const found = allCompanies.find((c) => c.id === compId);
      if (found && conf >= 0.65) detectedCompany = found.name;
    }

    if (existingTicketId) {
      return {
        action: 'append_ticket',
        existingTicketId,
        detectedCompany,
        draftTitle: buildSmartTitleFromMessages(messages),
        draftSummary: buildSummaryFromMessages(messages),
        routingReasoning: routeNote,
        usedAi: true,
      };
    }

    // 2. If not linked to an open ticket, check whether it's noise or deserves a new ticket
    if (actionAns?.choice === 'ruido') {
      const pct = Math.round((actionAns.confidence ?? 0) * 100);
      return {
        action: 'ignore',
        existingTicketId: null,
        detectedCompany,
        draftTitle: '',
        draftSummary: '',
        routingReasoning: `Descartado como ruido por ${settings.geminiModel} (${pct}%).`,
        usedAi: true,
      };
    }

    // 3. Lexical dedupe safety net before opening a brand-new ticket
    const lexMatch = findLexicallySimilarCandidate(messages, candidateTickets);
    if (lexMatch) {
      return {
        action: 'append_ticket',
        existingTicketId: lexMatch.ticket.id,
        detectedCompany,
        draftTitle: buildSmartTitleFromMessages(messages),
        draftSummary: buildSummaryFromMessages(messages),
        routingReasoning: `Agrupado por similitud alta con #${lexMatch.ticket.id} (${
          lexMatch.matchTier === 'same_person' ? 'misma persona' : 'misma empresa'
        })`,
        usedAi: true,
      };
    }

    const pct = Math.round((actionAns?.confidence ?? 0) * 100);
    return {
      action: 'create_ticket',
      existingTicketId: null,
      detectedCompany,
      draftTitle: buildSmartTitleFromMessages(messages),
      draftSummary: buildSummaryFromMessages(messages),
      routingReasoning: `Nuevo ticket detectado por ${settings.geminiModel} (${pct}%)`,
      usedAi: true,
    };
  }

  // Fallback when user configures a generative model (e.g. gemini-4-hydrogen) for Step 1 routing
  const ai = new GoogleGenAI({ apiKey: settings.geminiApiKey });
  const effectiveThinking = normalizeThinkingLevelForModel(
    settings.geminiModel,
    settings.geminiThinkingLevel
  );

  const openTicketsContext =
    candidateTickets.length > 0
      ? `Tickets ABIERTOS candidatos (prioriza PRIMERO MISMA PERSONA, DESPUÉS MISMA EMPRESA):\n${candidateTickets
          .map(
            (c) =>
              `- ID ${c.ticket.id} [${
                c.matchTier === 'same_person' ? 'MISMA PERSONA' : 'MISMA EMPRESA'
              } | de ${c.ticket.senderName} (${c.ticket.companyName})]: "${c.ticket.title}" — ${c.ticket.summary}`
          )
          .join('\n')}`
      : 'No hay tickets abiertos candidatos.';

  const companyList =
    !mappedCompany && allCompanies.length > 0
      ? `Empresas registradas: ${allCompanies.map((c) => `"${c.name}"`).join(', ')}.`
      : '';

  const routingPrompt = `Paso 1 — Ruteo de mensajes de WhatsApp (NO clasifiques tipo ni prioridad todavía).
${chatContext}
${companyContext}
${companyList}

${openTicketsContext}${examplesBlock}

Mensajes recibidos:
${transcript}

Decide:
1. "action":
   - "append_ticket": si el mensaje se relaciona o da seguimiento a uno de los tickets abiertos listados (pon su ID en existingTicketId).
   - "create_ticket": si es un problema, solicitud, mejora o consulta nueva que amerita crear ticket.
   - "ignore": si es ruido, saludo, agradecimiento o plática casual sin acción.
2. "existingTicketId": ID entero del ticket abierto si action="append_ticket", si no 0.
3. "detectedCompany": nombre exacto de la empresa si se reconoce, si no "".
4. "reasoning": 1 frase breve.`;

  const genBlocks: MultimodalBlock[] = [
    { type: 'text', text: routingPrompt },
    ...buildMediaBlocks(messages, 4, 8 * 1024 * 1024),
  ];

  try {
    const interaction = await ai.interactions.create({
      model: settings.geminiModel,
      input:
        genBlocks.length === 1 && genBlocks[0].type === 'text'
          ? genBlocks[0].text
          : ([{ type: 'user_input', content: genBlocks }] as never),
      generation_config: { thinking_level: effectiveThinking },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['append_ticket', 'create_ticket', 'ignore'] },
            existingTicketId: { type: 'integer' },
            detectedCompany: { type: 'string' },
            reasoning: { type: 'string' },
          },
          required: ['action', 'existingTicketId', 'detectedCompany', 'reasoning'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) throw new RetryableAiError('Gemini devolvió una respuesta vacía en ruteo.');

    const parsed = JSON.parse(rawText) as {
      action: RoutingAction;
      existingTicketId: number;
      detectedCompany: string;
      reasoning: string;
    };

    const validIds = new Set(candidateTickets.map((c) => c.ticket.id));
    let matchedId =
      parsed.action === 'append_ticket' && validIds.has(parsed.existingTicketId)
        ? parsed.existingTicketId
        : null;

    if (!matchedId && parsed.action === 'create_ticket') {
      const lex = findLexicallySimilarCandidate(messages, candidateTickets);
      if (lex) matchedId = lex.ticket.id;
    }

    const finalAction: RoutingAction = matchedId
      ? 'append_ticket'
      : parsed.action === 'ignore'
        ? 'ignore'
        : 'create_ticket';

    return {
      action: finalAction,
      existingTicketId: matchedId,
      detectedCompany: parsed.detectedCompany?.trim() || mappedCompany?.name || null,
      draftTitle: buildSmartTitleFromMessages(messages),
      draftSummary: buildSummaryFromMessages(messages),
      routingReasoning: parsed.reasoning || '',
      usedAi: true,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = (err as { status?: number })?.status;
    if (isRetryableHttpOrMessage(status, msg)) {
      throw new RetryableAiError(
        `Límite temporal o error de red con Gemini (${msg.slice(0, 140)}). Se reintentará automáticamente.`
      );
    }
    throw err;
  }
}

// ============================================================================
// STEP 2: CONSOLIDATE TICKET (Executive Title + Clean Description across ALL messages + media)
// ============================================================================

export interface TicketSummaryDraft {
  title: string;
  summary: string;
  usage?: {
    inputTokens: number;
    thoughtTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  latencyMs?: number;
  model?: string;
  thinkingLevel?: ThinkingLevel;
}

export async function generateTicketTitleAndSummary(
  ticket: Ticket,
  options?: {
    force?: boolean;
    overrideModel?: string;
    overrideThinkingLevel?: ThinkingLevel;
  }
): Promise<TicketSummaryDraft | null> {
  const settings = getInternalSettings();
  if (!settings.geminiApiKey) {
    if (options?.force) throw new MissingApiKeyError();
    return null;
  }
  if (!options?.force && !settings.enableAiSummary) {
    return null;
  }

  const summaryModel = (options?.overrideModel || settings.summaryModel).trim();
  if (!summaryModel || summaryModel.toLowerCase().includes('decision')) {
    if (options?.force) {
      throw new Error(
        'El modelo de redacción debe ser un modelo generativo (ej. gemini-4-hydrogen o gemini-3.5-flash-lite), no gemini-decision-1.'
      );
    }
    return null;
  }

  const effectiveThinking = normalizeThinkingLevelForModel(
    summaryModel,
    options?.overrideThinkingLevel || settings.summaryThinkingLevel
  );

  const messages = ticket.messages || [];
  if (messages.length === 0) return null;

  const transcript = messages
    .map((m, idx) => {
      const time = new Date(m.receivedAt).toLocaleString('es-MX', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      const chatOrigin = m.isGroup ? `[Grupo: ${m.chatName}] ` : '';
      const mediaTag = m.mediaType !== 'text' ? `[${m.mediaType.toUpperCase()}] ` : '';
      return `${idx + 1}. [${time}] ${chatOrigin}${m.senderName || 'Cliente'}: ${mediaTag}${m.body}`;
    })
    .join('\n');

  const promptText = `Eres un asistente de soporte y operaciones B2B. Tu tarea es redactar un TÍTULO claro y una DESCRIPCIÓN consolidada del caso integrando TODOS los mensajes acumulados en este ticket (pueden incluir mensajes iniciales, respuestas, capturas de pantalla, notas de voz o tickets fusionados).

Datos del ticket:
- Empresa: ${ticket.companyName}
- Total de mensajes en el hilo: ${messages.length}

Instrucciones de redacción configuradas por el usuario:
${settings.summaryPrompt}

Historial completo de mensajes del ticket (en orden cronológico):
${transcript}

Reglas obligatorias:
1. Devuelve JSON válido con "title" y "summary" en español.
2. "title": máximo 75 caracteres, concreto, accionable y sin saludos ni relleno.
3. "summary": consolida toda la información útil de TODOS los mensajes (incluyendo lo escuchado en notas de voz o visto en imágenes adjuntas). Deja claro cuál es el problema, solicitud o duda ACTUAL, el impacto operativo/urgencia si se menciona, y si alguna parte inicial ya se resolvió en la conversación.`;

  const inputBlocks: MultimodalBlock[] = [
    { type: 'text', text: promptText },
    ...buildMediaBlocks(messages, 4, 6 * 1024 * 1024),
  ];

  const ai = new GoogleGenAI({ apiKey: settings.geminiApiKey });
  const t0 = Date.now();
  const interaction = await ai.interactions.create({
    model: summaryModel,
    input:
      inputBlocks.length === 1 && inputBlocks[0].type === 'text'
        ? inputBlocks[0].text
        : ([{ type: 'user_input', content: inputBlocks }] as never),
    generation_config: {
      thinking_level: effectiveThinking,
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          summary: { type: 'string' },
        },
        required: ['title', 'summary'],
      },
    },
  });
  const latencyMs = Date.now() - t0;

  const rawText = interaction.output_text?.trim();
  if (!rawText) return null;

  const parsed = JSON.parse(rawText) as { title?: string; summary?: string };
  const title = (parsed.title || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const summary = (parsed.summary || '').trim();
  if (!title || !summary) return null;

  const usage = {
    inputTokens: Number(interaction.usage?.total_input_tokens ?? 0),
    thoughtTokens: Number(interaction.usage?.total_thought_tokens ?? 0),
    outputTokens: Number(interaction.usage?.total_output_tokens ?? 0),
    totalTokens: Number(interaction.usage?.total_tokens ?? 0),
  };

  return {
    title,
    summary,
    usage,
    latencyMs,
    model: summaryModel,
    thinkingLevel: effectiveThinking,
  };
}

// ============================================================================
// STEP 3: CLASSIFY CONSOLIDATED TICKET (Type: bug/soporte/mejora/consulta + Priority)
// Runs on the CLEAN consolidated title + description for much higher accuracy!
// ============================================================================

export async function classifyConsolidatedTicket(params: {
  ticket: Ticket;
  company: Company | null;
  routingNote?: string;
}): Promise<TicketClassificationResult> {
  const { ticket, company, routingNote } = params;
  const settings = getInternalSettings();
  if (!settings.geminiApiKey) {
    throw new MissingApiKeyError();
  }

  const companyContext = company
    ? `Empresa: "${company.name}".${company.notes ? ` Notas de la empresa: ${company.notes}.` : ''}${
        company.defaultPriority
          ? ` Prioridad base preferida de esta empresa: ${company.defaultPriority}.`
          : ''
      }`
    : `Empresa: ${ticket.companyName}.`;

  const consolidatedInput = `${companyContext}
Origen: ${ticket.isGroup ? `Grupo "${ticket.chatName}"` : `Chat con ${ticket.senderName}`} (${
    ticket.messages?.length ?? ticket.messageCount ?? 1
  } mensaje(s) en el hilo)

TÍTULO DEL TICKET:
${ticket.title}

DESCRIPCIÓN CONSOLIDADA DEL PROBLEMA / SOLICITUD:
${ticket.summary}`;

  if (settings.geminiModel.toLowerCase().includes('decision')) {
    const parsed = await callDecisionsApi({
      apiKey: settings.geminiApiKey,
      model: settings.geminiModel,
      inputBlocks: [{ type: 'text', text: consolidatedInput }],
      questions: {
        ticket_type: {
          type: 'choice',
          instructions:
            'Clasifica el TIPO principal de este ticket consolidado de soporte/operaciones B2B.',
          criteria: {
            bug: 'Fallo técnico o mal funcionamiento de la plataforma: errores al guardar/cargar, información que no aparece, visitas o registros duplicados, tareas acumuladas por error, fallos en correos/envíos del sistema o pantallas bloqueadas.',
            soporte:
              'Solicitud operativa que se resuelve gestionando datos, accesos o configuraciones existentes sin programar nuevas funciones: corregir GPS/ubicación de unidades, liberar o asignar correos/usuarios, subir plantillas, eliminar duplicados puntuales o ajustar horarios.',
            mejora:
              'Solicitud de una nueva funcionalidad, nueva regla de negocio, filtro o cambio de comportamiento que hoy no existe en la plataforma (por ejemplo agregar una regla de avisos por jerarquía/sucursal).',
            consulta:
              'Pregunta informativa, duda de uso, solicitud de explicación (por ejemplo por qué salió una calificación o cómo iniciar pruebas) o cotización que solo requiere respuesta sin intervención técnica.',
          },
        },
        priority: {
          type: 'choice',
          instructions:
            'Asigna la PRIORIDAD operativa actual de este ticket consolidado considerando impacto, urgencia y notas de la empresa.',
          criteria: {
            alta: 'Impacto operativo inmediato o bloqueante: módulo/plataforma fallando en producción, usuarios bloqueados sin poder supervisar o trabajar, problema urgente para hoy o incidencia crítica de cliente VIP.',
            media:
              'Soporte operativo estándar, corrección de datos/accesos, bug no bloqueante o mejora importante a atender en el flujo normal de trabajo.',
            baja: 'Consulta informativa sin prisa, mejora menor a futuro, solicitud sin urgencia o caso donde el cliente indicó que puede esperar.',
          },
        },
      },
    });

    const typeAns = parsed.answers?.ticket_type;
    const prioAns = parsed.answers?.priority;

    const validTypes: TicketType[] = ['bug', 'soporte', 'mejora', 'consulta'];
    const type = (
      validTypes.includes(typeAns?.choice as TicketType) ? typeAns!.choice : 'soporte'
    ) as TicketType;

    const priority = (
      ['alta', 'media', 'baja'].includes(prioAns?.choice || '')
        ? prioAns!.choice
        : company?.defaultPriority || 'media'
    ) as TicketPriority;

    const classConf =
      typeof typeAns?.confidence === 'number'
        ? typeAns.confidence
        : (typeAns?.probabilities?.[type] ?? null);
    const prioConf =
      typeof prioAns?.confidence === 'number'
        ? prioAns.confidence
        : (prioAns?.probabilities?.[priority] ?? null);

    const typePct = Math.round((classConf ?? 0) * 100);
    const prioPct = Math.round((prioConf ?? 0) * 100);
    const routingSuffix = routingNote ? ` · ${routingNote}` : '';

    return {
      type,
      priority,
      classificationConfidence: classConf,
      priorityConfidence: prioConf,
      reasoning: `${settings.geminiModel} (Paso 3) · Tipo: ${type} (${typePct}%) · Prioridad: ${priority} (${prioPct}%)${routingSuffix}`,
    };
  }

  // Generative classifier path (Interactions API)
  const ai = new GoogleGenAI({ apiKey: settings.geminiApiKey });
  const effectiveThinking = normalizeThinkingLevelForModel(
    settings.geminiModel,
    settings.geminiThinkingLevel
  );

  const interaction = await ai.interactions.create({
    model: settings.geminiModel,
    input: `Clasifica este ticket ya consolidado en TIPO y PRIORIDAD:\n\n${consolidatedInput}\n\nTipos válidos:
- bug: fallo técnico o mal funcionamiento de la plataforma.
- soporte: gestión operativa de datos, GPS, accesos, correos, plantillas o configuraciones existentes.
- mejora: nueva regla, filtro o funcionalidad que hoy no existe.
- consulta: duda informativa o explicación sin intervención técnica.`,
    generation_config: { thinking_level: effectiveThinking },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['bug', 'soporte', 'mejora', 'consulta'] },
          priority: { type: 'string', enum: ['alta', 'media', 'baja'] },
          classificationConfidence: { type: 'number' },
          priorityConfidence: { type: 'number' },
          reasoning: { type: 'string' },
        },
        required: [
          'type',
          'priority',
          'classificationConfidence',
          'priorityConfidence',
          'reasoning',
        ],
      },
    },
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) throw new RetryableAiError('Gemini devolvió respuesta vacía en Paso 3.');

  const parsed = JSON.parse(rawText) as {
    type: TicketType;
    priority: TicketPriority;
    classificationConfidence?: number;
    priorityConfidence?: number;
    reasoning: string;
  };

  const clamp01 = (v: unknown): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return Math.max(0, Math.min(1, v > 1 ? v / 100 : v));
  };

  return {
    type: parsed.type,
    priority: parsed.priority,
    classificationConfidence: clamp01(parsed.classificationConfidence),
    priorityConfidence: clamp01(parsed.priorityConfidence),
    reasoning: `${parsed.reasoning} (${settings.geminiModel} · Paso 3)${routingNote ? ` · ${routingNote}` : ''}`,
  };
}

// ============================================================================
// BENCHMARK HELPER (Compare thinking levels on any ticket without mutating DB)
// ============================================================================

function estimatePaidCostPer1k(
  model: string,
  inputTokens: number,
  thoughtTokens: number,
  outputTokens: number
): number | null {
  const m = model.toLowerCase();
  if (m.includes('gemini-4-hydrogen')) {
    const perCall =
      (inputTokens / 1_000_000) * 1.5 + ((thoughtTokens + outputTokens) / 1_000_000) * 7.5;
    return Number((perCall * 1000).toFixed(4));
  }
  return null;
}

export async function benchmarkTicketThinkingLevels(
  ticket: Ticket,
  options?: { model?: string; levels?: ThinkingLevel[] }
): Promise<ThinkingBenchmarkItem[]> {
  const settings = getInternalSettings();
  const model = (options?.model || settings.summaryModel || 'gemini-4-hydrogen').trim();
  const supported = getSupportedThinkingLevels(model).levels;
  const levelsToRun =
    options?.levels && options.levels.length > 0
      ? options.levels.filter((l) => supported.includes(l))
      : supported;

  const results: ThinkingBenchmarkItem[] = [];
  for (const level of levelsToRun) {
    const t0 = Date.now();
    try {
      const draft = await generateTicketTitleAndSummary(ticket, {
        force: true,
        overrideModel: model,
        overrideThinkingLevel: level,
      });
      const inputTokens = draft?.usage?.inputTokens ?? 0;
      const thoughtTokens = draft?.usage?.thoughtTokens ?? 0;
      const outputTokens = draft?.usage?.outputTokens ?? 0;
      const totalTokens = draft?.usage?.totalTokens ?? inputTokens + thoughtTokens + outputTokens;

      results.push({
        thinkingLevel: level,
        model,
        latencyMs: draft?.latencyMs ?? Date.now() - t0,
        inputTokens,
        thoughtTokens,
        outputTokens,
        totalTokens,
        estimatedPaidCostPer1kUsd: estimatePaidCostPer1k(
          model,
          inputTokens,
          thoughtTokens,
          outputTokens
        ),
        title: draft?.title || '',
        summary: draft?.summary || '',
      });
    } catch (err: unknown) {
      results.push({
        thinkingLevel: level,
        model,
        latencyMs: Date.now() - t0,
        inputTokens: 0,
        thoughtTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedPaidCostPer1kUsd: null,
        title: '',
        summary: '',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return results;
}
