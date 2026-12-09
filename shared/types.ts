export type TicketType = 'bug' | 'soporte' | 'mejora' | 'consulta';
export type TicketPriority = 'alta' | 'media' | 'baja';
export type TicketStatus = 'nuevo' | 'en_progreso' | 'resuelto' | 'descartado';
export type MediaType = 'text' | 'audio' | 'image' | 'document' | 'other';
export type MessageStatus = 'pending' | 'processing' | 'processed' | 'ignored' | 'failed';

export interface Company {
  id: number;
  name: string;
  notes: string;
  defaultPriority: TicketPriority | null;
  createdAt: string;
  openTicketsCount?: number;
  sourcesCount?: number;
}

export interface SourceMapping {
  id: number;
  jid: string;
  altJid: string | null;
  phone: string | null;
  displayName: string;
  isGroup: boolean;
  companyId: number | null;
  companyName: string | null;
  ignored: boolean;
  lastSeenAt: string;
}

export interface RawMessage {
  id: number;
  waMessageId: string;
  chatJid: string;
  chatName: string;
  isGroup: boolean;
  senderJid: string;
  senderPhone: string | null;
  senderName: string;
  body: string;
  mediaType: MediaType;
  mediaPath: string | null;
  mediaMime: string | null;
  status: MessageStatus;
  ticketId: number | null;
  errorMessage: string | null;
  receivedAt: string;
}

export interface Ticket {
  id: number;
  title: string;
  summary: string;
  type: TicketType;
  priority: TicketPriority;
  status: TicketStatus;
  companyId: number | null;
  companyName: string;
  detectedCompany: string | null;
  chatJid: string;
  chatName: string;
  isGroup: boolean;
  senderName: string;
  senderPhone: string | null;
  aiReasoning: string;
  classificationConfidence: number | null;
  priorityConfidence: number | null;
  confidenceReviewed: boolean;
  manualClassificationLock: boolean;
  internalNotes: string;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
  messages?: RawMessage[];
}

export interface WhatsAppState {
  status: 'disconnected' | 'connecting' | 'qr' | 'connected' | 'logged_out';
  qrDataUrl: string | null;
  pairingCode: string | null;
  phoneNumber: string | null;
  userName: string | null;
  lastError: string | null;
}

export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export function getSupportedThinkingLevels(model: string): {
  levels: ThinkingLevel[];
  defaultLevel: ThinkingLevel;
} {
  const m = model.trim().toLowerCase();
  if (m.includes('gemini-4-hydrogen') || m.includes('gemini-4-neon')) {
    return { levels: ['low', 'medium', 'high', 'xhigh'], defaultLevel: 'high' };
  }
  if (m.includes('gemini-4-carbon') || m.includes('gemini-4-argon') || m.includes('gemini-3.8-flash')) {
    return { levels: ['low', 'medium', 'high'], defaultLevel: 'medium' };
  }
  if (m.includes('flash-lite')) {
    return { levels: ['minimal', 'low', 'medium', 'high'], defaultLevel: 'minimal' };
  }
  if (m.includes('gemini-3')) {
    return { levels: ['minimal', 'low', 'medium', 'high'], defaultLevel: 'medium' };
  }
  return { levels: ['low', 'medium', 'high'], defaultLevel: 'medium' };
}

export function normalizeThinkingLevelForModel(
  model: string,
  requested: ThinkingLevel | undefined
): ThinkingLevel {
  const { levels, defaultLevel } = getSupportedThinkingLevels(model);
  if (!requested) return defaultLevel;
  if (levels.includes(requested)) return requested;
  if (requested === 'minimal') return levels[0];
  if (requested === 'xhigh') return levels[levels.length - 1];
  return defaultLevel;
}

export interface AppSettingsPublic {
  hasGeminiApiKey: boolean;
  geminiApiKeyMasked: string;
  geminiModel: string;
  geminiThinkingLevel: ThinkingLevel;
  enableAiSummary: boolean;
  summaryModel: string;
  summaryThinkingLevel: ThinkingLevel;
  summaryPrompt: string;
  lowConfidenceThreshold: number;
  debounceSeconds: number;
  listenGroups: boolean;
}

export interface ThinkingBenchmarkItem {
  thinkingLevel: ThinkingLevel;
  model: string;
  latencyMs: number;
  inputTokens: number;
  thoughtTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedPaidCostPer1kUsd: number | null;
  title: string;
  summary: string;
  error?: string;
}

export interface DashboardStats {
  totalOpen: number;
  highPriorityOpen: number;
  bugsOpen: number;
  soporteOpen: number;
  mejorasOpen: number;
  consultasOpen: number;
  unassignedOpen: number;
  resolvedToday: number;
  pendingQueue: number;
  ignoredExamplesCount: number;
}

export interface IgnoredExample {
  id: number;
  sampleText: string;
  normalizedText: string;
  reason: string;
  chatJid: string | null;
  chatName: string;
  sourceTicketId: number | null;
  matchCount: number;
  createdAt: string;
}
