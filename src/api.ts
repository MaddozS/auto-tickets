import type {
  AppSettingsPublic,
  Company,
  DashboardStats,
  IgnoredExample,
  RawMessage,
  SourceMapping,
  ThinkingBenchmarkItem,
  ThinkingLevel,
  Ticket,
  TicketPriority,
  TicketStatus,
  TicketType,
  WhatsAppState,
} from '../shared/types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Error HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getStats: () => request<DashboardStats>('/api/stats'),

  getWhatsAppState: () => request<WhatsAppState>('/api/whatsapp/state'),
  connectWhatsApp: () =>
    request<WhatsAppState>('/api/whatsapp/connect', { method: 'POST' }),
  requestPairingCode: (phoneNumber: string) =>
    request<{ code: string; state: WhatsAppState }>('/api/whatsapp/pairing-code', {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }),
  disconnectWhatsApp: () =>
    request<WhatsAppState>('/api/whatsapp/disconnect', { method: 'POST' }),
  logoutWhatsApp: () =>
    request<WhatsAppState>('/api/whatsapp/logout', { method: 'POST' }),

  listTickets: (filters?: {
    status?: string;
    priority?: string;
    type?: string;
    companyId?: string;
    search?: string;
  }) => {
    const params = new URLSearchParams();
    if (filters?.status) params.set('status', filters.status);
    if (filters?.priority) params.set('priority', filters.priority);
    if (filters?.type) params.set('type', filters.type);
    if (filters?.companyId) params.set('companyId', filters.companyId);
    if (filters?.search) params.set('search', filters.search);
    const qs = params.toString();
    return request<Ticket[]>(`/api/tickets${qs ? `?${qs}` : ''}`);
  },
  getTicket: (id: number) => request<Ticket>(`/api/tickets/${id}`),
  updateTicket: (
    id: number,
    patch: {
      title?: string;
      summary?: string;
      type?: TicketType;
      priority?: TicketPriority;
      status?: TicketStatus;
      companyId?: number | null;
      internalNotes?: string;
      confidenceReviewed?: boolean;
    }
  ) =>
    request<Ticket>(`/api/tickets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  markNotATicket: (id: number, reason?: string) =>
    request<{ ticket: Ticket; example: IgnoredExample }>(`/api/tickets/${id}/not-a-ticket`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || '' }),
    }),
  mergeTickets: (primaryId: number, secondaryIds: number[]) =>
    request<Ticket>('/api/tickets/merge', {
      method: 'POST',
      body: JSON.stringify({ primaryId, secondaryIds }),
    }),
  regenerateTicketSummary: (id: number) =>
    request<Ticket>(`/api/tickets/${id}/regenerate-summary`, { method: 'POST' }),
  benchmarkTicketThinking: (id: number, input?: { model?: string; levels?: ThinkingLevel[] }) =>
    request<{ ticketId: number; results: ThinkingBenchmarkItem[] }>(
      `/api/tickets/${id}/benchmark-thinking`,
      {
        method: 'POST',
        body: JSON.stringify(input || {}),
      }
    ),
  deleteTicket: (id: number) =>
    request<{ ok: boolean }>(`/api/tickets/${id}`, { method: 'DELETE' }),

  listIgnoredExamples: () => request<IgnoredExample[]>('/api/ignored-examples'),
  addIgnoredExample: (input: { sampleText: string; reason?: string }) =>
    request<IgnoredExample>('/api/ignored-examples', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteIgnoredExample: (id: number) =>
    request<{ ok: boolean }>(`/api/ignored-examples/${id}`, { method: 'DELETE' }),

  listCompanies: () => request<Company[]>('/api/companies'),
  createCompany: (input: {
    name: string;
    notes?: string;
    defaultPriority?: TicketPriority | null;
  }) =>
    request<Company>('/api/companies', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateCompany: (
    id: number,
    patch: { name?: string; notes?: string; defaultPriority?: TicketPriority | null }
  ) =>
    request<Company>(`/api/companies/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteCompany: (id: number) =>
    request<{ ok: boolean }>(`/api/companies/${id}`, { method: 'DELETE' }),

  listSources: () => request<SourceMapping[]>('/api/sources'),
  updateSource: (
    id: number,
    patch: {
      companyId?: number | null;
      ignored?: boolean;
      displayName?: string;
      applyToExistingTickets?: boolean;
    }
  ) =>
    request<SourceMapping>(`/api/sources/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listMessages: (limit = 60) => request<RawMessage[]>(`/api/messages?limit=${limit}`),
  retryFailedMessages: () =>
    request<{ retriedChats: number }>('/api/messages/retry-failed', { method: 'POST' }),

  simulateMessage: (input: {
    senderName: string;
    senderPhone: string;
    chatName?: string;
    isGroup: boolean;
    messages: string[];
  }) =>
    request<{ ok: boolean; chatJid: string; messages: RawMessage[] }>('/api/simulate', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getSettings: () => request<AppSettingsPublic>('/api/settings'),
  updateSettings: (patch: {
    geminiApiKey?: string;
    geminiModel?: string;
    geminiThinkingLevel?: ThinkingLevel;
    enableAiSummary?: boolean;
    summaryModel?: string;
    summaryThinkingLevel?: ThinkingLevel;
    summaryPrompt?: string;
    lowConfidenceThreshold?: number;
    debounceSeconds?: number;
    listenGroups?: boolean;
  }) =>
    request<AppSettingsPublic>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
};

export function getTicketConfidenceMeta(ticket: Ticket, thresholdPct = 70) {
  const classPct =
    ticket.classificationConfidence !== null && ticket.classificationConfidence !== undefined
      ? Math.round(ticket.classificationConfidence * 100)
      : null;
  const prioPct =
    ticket.priorityConfidence !== null && ticket.priorityConfidence !== undefined
      ? Math.round(ticket.priorityConfidence * 100)
      : null;
  const values = [classPct, prioPct].filter((v): v is number => v !== null);
  const lowestPct = values.length > 0 ? Math.min(...values) : null;
  const isLowConfidence =
    !ticket.confidenceReviewed && lowestPct !== null && lowestPct < thresholdPct;

  return { classPct, prioPct, lowestPct, isLowConfidence, thresholdPct };
}

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return 'ahora';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `hace ${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `hace ${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `hace ${diffDay}d`;
  return date.toLocaleDateString('es-MX', { day: '2-digit', month: 'short' });
}
