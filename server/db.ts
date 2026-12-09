import { DatabaseSync } from 'node:sqlite';
import { envConfig } from './config.js';
import type {
  AppSettingsPublic,
  Company,
  DashboardStats,
  IgnoredExample,
  MediaType,
  MessageStatus,
  RawMessage,
  SourceMapping,
  ThinkingLevel,
  Ticket,
  TicketPriority,
  TicketStatus,
  TicketType,
} from '../shared/types.js';

const db = new DatabaseSync(envConfig.dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    notes TEXT NOT NULL DEFAULT '',
    default_priority TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jid TEXT NOT NULL UNIQUE,
    alt_jid TEXT DEFAULT NULL,
    phone TEXT DEFAULT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    is_group INTEGER NOT NULL DEFAULT 0,
    company_id INTEGER DEFAULT NULL REFERENCES companies(id) ON DELETE SET NULL,
    ignored INTEGER NOT NULL DEFAULT 0,
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_sources_alt_jid ON sources(alt_jid);
  CREATE INDEX IF NOT EXISTS idx_sources_phone ON sources(phone);

  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('bug', 'soporte', 'mejora', 'consulta')),
    priority TEXT NOT NULL CHECK(priority IN ('alta', 'media', 'baja')),
    status TEXT NOT NULL DEFAULT 'nuevo' CHECK(status IN ('nuevo', 'en_progreso', 'resuelto', 'descartado')),
    company_id INTEGER DEFAULT NULL REFERENCES companies(id) ON DELETE SET NULL,
    detected_company TEXT DEFAULT NULL,
    chat_jid TEXT NOT NULL,
    chat_name TEXT NOT NULL DEFAULT '',
    is_group INTEGER NOT NULL DEFAULT 0,
    sender_name TEXT NOT NULL DEFAULT '',
    sender_phone TEXT DEFAULT NULL,
    ai_reasoning TEXT NOT NULL DEFAULT '',
    classification_confidence REAL DEFAULT NULL,
    priority_confidence REAL DEFAULT NULL,
    confidence_reviewed INTEGER NOT NULL DEFAULT 0,
    manual_classification_lock INTEGER NOT NULL DEFAULT 0,
    internal_notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
  CREATE INDEX IF NOT EXISTS idx_tickets_company ON tickets(company_id);
  CREATE INDEX IF NOT EXISTS idx_tickets_chat_jid ON tickets(chat_jid);

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wa_message_id TEXT NOT NULL UNIQUE,
    chat_jid TEXT NOT NULL,
    chat_name TEXT NOT NULL DEFAULT '',
    is_group INTEGER NOT NULL DEFAULT 0,
    sender_jid TEXT NOT NULL DEFAULT '',
    sender_phone TEXT DEFAULT NULL,
    sender_name TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    media_type TEXT NOT NULL DEFAULT 'text',
    media_path TEXT DEFAULT NULL,
    media_mime TEXT DEFAULT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'processed', 'ignored', 'failed')),
    ticket_id INTEGER DEFAULT NULL REFERENCES tickets(id) ON DELETE SET NULL,
    error_message TEXT DEFAULT NULL,
    received_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status);
  CREATE INDEX IF NOT EXISTS idx_messages_chat_jid ON messages(chat_jid);
  CREATE INDEX IF NOT EXISTS idx_messages_ticket_id ON messages(ticket_id);

  CREATE TABLE IF NOT EXISTS ignored_examples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sample_text TEXT NOT NULL,
    normalized_text TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL DEFAULT '',
    chat_jid TEXT DEFAULT NULL,
    chat_name TEXT NOT NULL DEFAULT '',
    source_ticket_id INTEGER DEFAULT NULL,
    match_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_ignored_examples_created ON ignored_examples(created_at DESC);
`);

// Recover any messages stuck in 'processing' from an unexpected crash
db.prepare(`UPDATE messages SET status = 'pending' WHERE status = 'processing'`).run();

// Safe schema migrations for existing SQLite databases
{
  const ticketTableSql = (
    db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='tickets'`).get() as
      | { sql?: string }
      | undefined
  )?.sql || '';

  const ticketColumns = new Set(
    (db.prepare(`PRAGMA table_info(tickets)`).all() as Array<{ name: string }>).map((c) => c.name)
  );

  // Upgrade legacy CHECK(type IN ('peticion', 'consulta')) to 4-type taxonomy safely preserving all IDs & relations
  if (ticketTableSql.includes("'peticion'")) {
    const hasClassConf = ticketColumns.has('classification_confidence');
    const hasPrioConf = ticketColumns.has('priority_confidence');
    const hasReviewed = ticketColumns.has('confidence_reviewed');
    const hasManualLock = ticketColumns.has('manual_classification_lock');

    db.exec(`PRAGMA foreign_keys = OFF;`);
    db.exec(`BEGIN;`);
    try {
      db.exec(`
        CREATE TABLE tickets_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          summary TEXT NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('bug', 'soporte', 'mejora', 'consulta')),
          priority TEXT NOT NULL CHECK(priority IN ('alta', 'media', 'baja')),
          status TEXT NOT NULL DEFAULT 'nuevo' CHECK(status IN ('nuevo', 'en_progreso', 'resuelto', 'descartado')),
          company_id INTEGER DEFAULT NULL REFERENCES companies(id) ON DELETE SET NULL,
          detected_company TEXT DEFAULT NULL,
          chat_jid TEXT NOT NULL,
          chat_name TEXT NOT NULL DEFAULT '',
          is_group INTEGER NOT NULL DEFAULT 0,
          sender_name TEXT NOT NULL DEFAULT '',
          sender_phone TEXT DEFAULT NULL,
          ai_reasoning TEXT NOT NULL DEFAULT '',
          classification_confidence REAL DEFAULT NULL,
          priority_confidence REAL DEFAULT NULL,
          confidence_reviewed INTEGER NOT NULL DEFAULT 0,
          manual_classification_lock INTEGER NOT NULL DEFAULT 0,
          internal_notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        INSERT INTO tickets_migrated (
          id, title, summary, type, priority, status,
          company_id, detected_company, chat_jid, chat_name, is_group,
          sender_name, sender_phone, ai_reasoning,
          classification_confidence, priority_confidence, confidence_reviewed,
          manual_classification_lock, internal_notes, created_at, updated_at
        )
        SELECT
          id, title, summary,
          CASE type WHEN 'peticion' THEN 'soporte' WHEN 'consulta' THEN 'consulta' ELSE 'soporte' END,
          priority, status,
          company_id, detected_company, chat_jid, chat_name, is_group,
          sender_name, sender_phone, ai_reasoning,
          ${hasClassConf ? 'classification_confidence' : 'NULL'},
          ${hasPrioConf ? 'priority_confidence' : 'NULL'},
          ${hasReviewed ? 'confidence_reviewed' : '0'},
          ${hasManualLock ? 'manual_classification_lock' : '0'},
          internal_notes, created_at, updated_at
        FROM tickets;

        DROP TABLE tickets;
        ALTER TABLE tickets_migrated RENAME TO tickets;
        CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
        CREATE INDEX IF NOT EXISTS idx_tickets_company ON tickets(company_id);
        CREATE INDEX IF NOT EXISTS idx_tickets_chat_jid ON tickets(chat_jid);
      `);
      db.exec(`COMMIT;`);
    } catch (err) {
      db.exec(`ROLLBACK;`);
      throw err;
    } finally {
      db.exec(`PRAGMA foreign_keys = ON;`);
    }
  } else {
    if (!ticketColumns.has('classification_confidence')) {
      db.exec(`ALTER TABLE tickets ADD COLUMN classification_confidence REAL DEFAULT NULL`);
    }
    if (!ticketColumns.has('priority_confidence')) {
      db.exec(`ALTER TABLE tickets ADD COLUMN priority_confidence REAL DEFAULT NULL`);
    }
    if (!ticketColumns.has('confidence_reviewed')) {
      db.exec(`ALTER TABLE tickets ADD COLUMN confidence_reviewed INTEGER NOT NULL DEFAULT 0`);
    }
    if (!ticketColumns.has('manual_classification_lock')) {
      db.exec(`ALTER TABLE tickets ADD COLUMN manual_classification_lock INTEGER NOT NULL DEFAULT 0`);
    }
  }
}

// Backfill confidence percentages from existing ai_reasoning text (e.g. "Tipo: consulta (95%) · Prioridad: media (78%)")
{
  const missing = db
    .prepare(
      `SELECT id, ai_reasoning FROM tickets
       WHERE (classification_confidence IS NULL OR priority_confidence IS NULL)
         AND ai_reasoning != ''`
    )
    .all() as Array<{ id: number; ai_reasoning: string }>;
  const stmt = db.prepare(
    `UPDATE tickets
     SET classification_confidence = COALESCE(classification_confidence, ?),
         priority_confidence = COALESCE(priority_confidence, ?)
     WHERE id = ?`
  );
  for (const row of missing) {
    const classMatch = row.ai_reasoning.match(/Tipo:\s*\w+\s*\((\d+)%\)/i);
    const prioMatch = row.ai_reasoning.match(/Prioridad:\s*\w+\s*\((\d+)%\)/i);
    const cVal = classMatch ? Number(classMatch[1]) / 100 : null;
    const pVal = prioMatch ? Number(prioMatch[1]) / 100 : null;
    if (cVal !== null || pVal !== null) {
      stmt.run(cVal, pVal, row.id);
    }
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function getSettingRaw(key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

function setSettingRaw(key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

export interface InternalSettings {
  geminiApiKey: string;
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

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
]);

function parseThinkingLevel(raw: string | null | undefined, fallback: ThinkingLevel): ThinkingLevel {
  const val = (raw || '').trim().toLowerCase() as ThinkingLevel;
  return VALID_THINKING_LEVELS.has(val) ? val : fallback;
}

export function getInternalSettings(): InternalSettings {
  const apiKey = getSettingRaw('gemini_api_key') ?? envConfig.defaultGeminiApiKey;
  const model = getSettingRaw('gemini_model') ?? envConfig.defaultGeminiModel;
  const geminiThinkingRaw =
    getSettingRaw('gemini_thinking_level') ?? envConfig.defaultGeminiThinkingLevel;
  const enableSummaryRaw = getSettingRaw('enable_ai_summary');
  const summaryModel = getSettingRaw('summary_model') ?? envConfig.defaultSummaryModel;
  const summaryThinkingRaw =
    getSettingRaw('summary_thinking_level') ?? envConfig.defaultSummaryThinkingLevel;
  const summaryPrompt = getSettingRaw('summary_prompt') ?? envConfig.defaultSummaryPrompt;
  const lowConfRaw = getSettingRaw('low_confidence_threshold');
  const debounceRaw = getSettingRaw('debounce_seconds');
  const listenGroupsRaw = getSettingRaw('listen_groups');

  return {
    geminiApiKey: apiKey.trim(),
    geminiModel: (model || 'gemini-decision-1').trim(),
    geminiThinkingLevel: parseThinkingLevel(geminiThinkingRaw, 'low'),
    enableAiSummary:
      enableSummaryRaw !== null
        ? enableSummaryRaw === 'true'
        : envConfig.defaultEnableAiSummary,
    summaryModel: (summaryModel || 'gemini-4-hydrogen').trim(),
    summaryThinkingLevel: parseThinkingLevel(summaryThinkingRaw, 'low'),
    summaryPrompt: (summaryPrompt || envConfig.defaultSummaryPrompt).trim(),
    lowConfidenceThreshold: Math.min(
      95,
      Math.max(
        50,
        lowConfRaw !== null ? Number(lowConfRaw) : envConfig.defaultLowConfidenceThreshold
      )
    ),
    debounceSeconds: Math.max(
      3,
      debounceRaw !== null ? Number(debounceRaw) : envConfig.defaultDebounceSeconds
    ),
    listenGroups:
      listenGroupsRaw !== null
        ? listenGroupsRaw === 'true'
        : envConfig.defaultListenGroups,
  };
}

export function getPublicSettings(): AppSettingsPublic {
  const s = getInternalSettings();
  const key = s.geminiApiKey;
  const masked =
    key.length > 10 ? `${key.slice(0, 6)}...${key.slice(-4)}` : key ? '••••••' : '';
  return {
    hasGeminiApiKey: key.length > 0,
    geminiApiKeyMasked: masked,
    geminiModel: s.geminiModel,
    geminiThinkingLevel: s.geminiThinkingLevel,
    enableAiSummary: s.enableAiSummary,
    summaryModel: s.summaryModel,
    summaryThinkingLevel: s.summaryThinkingLevel,
    summaryPrompt: s.summaryPrompt,
    lowConfidenceThreshold: s.lowConfidenceThreshold,
    debounceSeconds: s.debounceSeconds,
    listenGroups: s.listenGroups,
  };
}

export function updateSettings(patch: {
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
}): AppSettingsPublic {
  if (typeof patch.geminiApiKey === 'string') {
    setSettingRaw('gemini_api_key', patch.geminiApiKey.trim());
  }
  if (typeof patch.geminiModel === 'string' && patch.geminiModel.trim()) {
    setSettingRaw('gemini_model', patch.geminiModel.trim());
  }
  if (patch.geminiThinkingLevel && VALID_THINKING_LEVELS.has(patch.geminiThinkingLevel)) {
    setSettingRaw('gemini_thinking_level', patch.geminiThinkingLevel);
  }
  if (typeof patch.enableAiSummary === 'boolean') {
    setSettingRaw('enable_ai_summary', String(patch.enableAiSummary));
  }
  if (typeof patch.summaryModel === 'string' && patch.summaryModel.trim()) {
    setSettingRaw('summary_model', patch.summaryModel.trim());
  }
  if (patch.summaryThinkingLevel && VALID_THINKING_LEVELS.has(patch.summaryThinkingLevel)) {
    setSettingRaw('summary_thinking_level', patch.summaryThinkingLevel);
  }
  if (typeof patch.summaryPrompt === 'string') {
    setSettingRaw('summary_prompt', patch.summaryPrompt.trim() || envConfig.defaultSummaryPrompt);
  }
  if (
    typeof patch.lowConfidenceThreshold === 'number' &&
    Number.isFinite(patch.lowConfidenceThreshold)
  ) {
    setSettingRaw(
      'low_confidence_threshold',
      String(Math.min(95, Math.max(50, Math.round(patch.lowConfidenceThreshold))))
    );
  }
  if (typeof patch.debounceSeconds === 'number' && Number.isFinite(patch.debounceSeconds)) {
    setSettingRaw('debounce_seconds', String(Math.max(3, Math.min(120, Math.round(patch.debounceSeconds)))));
  }
  if (typeof patch.listenGroups === 'boolean') {
    setSettingRaw('listen_groups', String(patch.listenGroups));
  }
  return getPublicSettings();
}

// --- Companies ---

export function listCompanies(): Company[] {
  const rows = db
    .prepare(
      `SELECT
        c.id,
        c.name,
        c.notes,
        c.default_priority,
        c.created_at,
        (SELECT COUNT(*) FROM tickets t WHERE t.company_id = c.id AND t.status IN ('nuevo', 'en_progreso')) AS open_tickets_count,
        (SELECT COUNT(*) FROM sources s WHERE s.company_id = c.id) AS sources_count
      FROM companies c
      ORDER BY c.name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    notes: String(r.notes ?? ''),
    defaultPriority: (r.default_priority as TicketPriority | null) ?? null,
    createdAt: String(r.created_at),
    openTicketsCount: Number(r.open_tickets_count ?? 0),
    sourcesCount: Number(r.sources_count ?? 0),
  }));
}

export function getCompanyById(id: number): Company | null {
  const r = db
    .prepare('SELECT id, name, notes, default_priority, created_at FROM companies WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    id: Number(r.id),
    name: String(r.name),
    notes: String(r.notes ?? ''),
    defaultPriority: (r.default_priority as TicketPriority | null) ?? null,
    createdAt: String(r.created_at),
  };
}

export function createCompany(input: {
  name: string;
  notes?: string;
  defaultPriority?: TicketPriority | null;
}): Company {
  const createdAt = nowIso();
  const res = db
    .prepare(
      `INSERT INTO companies (name, notes, default_priority, created_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(
      input.name.trim(),
      (input.notes ?? '').trim(),
      input.defaultPriority ?? null,
      createdAt
    );
  return getCompanyById(Number(res.lastInsertRowid))!;
}

export function updateCompany(
  id: number,
  patch: { name?: string; notes?: string; defaultPriority?: TicketPriority | null }
): Company | null {
  const existing = getCompanyById(id);
  if (!existing) return null;
  db.prepare(
    `UPDATE companies SET name = ?, notes = ?, default_priority = ? WHERE id = ?`
  ).run(
    patch.name !== undefined ? patch.name.trim() : existing.name,
    patch.notes !== undefined ? patch.notes.trim() : existing.notes,
    patch.defaultPriority !== undefined ? patch.defaultPriority : existing.defaultPriority,
    id
  );
  return getCompanyById(id);
}

export function deleteCompany(id: number): boolean {
  const res = db.prepare('DELETE FROM companies WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

// --- Sources (Groups & Individual Contacts, including @lid aliases) ---

function mapSourceRow(r: Record<string, unknown>): SourceMapping {
  return {
    id: Number(r.id),
    jid: String(r.jid),
    altJid: r.alt_jid ? String(r.alt_jid) : null,
    phone: r.phone ? String(r.phone) : null,
    displayName: String(r.display_name ?? ''),
    isGroup: Boolean(r.is_group),
    companyId: r.company_id !== null && r.company_id !== undefined ? Number(r.company_id) : null,
    companyName: r.company_name ? String(r.company_name) : null,
    ignored: Boolean(r.ignored),
    lastSeenAt: String(r.last_seen_at),
  };
}

export function listSources(): SourceMapping[] {
  const rows = db
    .prepare(
      `SELECT s.*, c.name AS company_name
       FROM sources s
       LEFT JOIN companies c ON c.id = s.company_id
       ORDER BY s.last_seen_at DESC`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapSourceRow);
}

export function getSourceByJidOrAlias(
  jid: string,
  altJid?: string | null,
  phone?: string | null
): SourceMapping | null {
  const row = db
    .prepare(
      `SELECT s.*, c.name AS company_name
       FROM sources s
       LEFT JOIN companies c ON c.id = s.company_id
       WHERE s.jid = ?
          OR (? IS NOT NULL AND (s.jid = ? OR s.alt_jid = ?))
          OR (? IS NOT NULL AND s.phone = ?)
       LIMIT 1`
    )
    .get(jid, altJid ?? null, altJid ?? null, altJid ?? null, phone ?? null, phone ?? null) as
    | Record<string, unknown>
    | undefined;
  return row ? mapSourceRow(row) : null;
}

export function upsertSource(input: {
  jid: string;
  altJid?: string | null;
  phone?: string | null;
  displayName?: string;
  isGroup: boolean;
}): SourceMapping {
  const now = nowIso();
  const existing = getSourceByJidOrAlias(input.jid, input.altJid, input.phone);

  if (existing) {
    const newDisplayName =
      input.displayName && input.displayName.trim()
        ? input.displayName.trim()
        : existing.displayName;
    const newAltJid = input.altJid || (input.jid !== existing.jid ? input.jid : existing.altJid);
    const newPhone = input.phone || existing.phone;

    db.prepare(
      `UPDATE sources
       SET alt_jid = ?, phone = ?, display_name = ?, last_seen_at = ?
       WHERE id = ?`
    ).run(newAltJid ?? null, newPhone ?? null, newDisplayName, now, existing.id);

    const updated = db
      .prepare(
        `SELECT s.*, c.name AS company_name
         FROM sources s
         LEFT JOIN companies c ON c.id = s.company_id
         WHERE s.id = ?`
      )
      .get(existing.id) as Record<string, unknown>;
    return mapSourceRow(updated);
  }

  const res = db
    .prepare(
      `INSERT INTO sources (jid, alt_jid, phone, display_name, is_group, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.jid,
      input.altJid ?? null,
      input.phone ?? null,
      (input.displayName || input.phone || input.jid).trim(),
      input.isGroup ? 1 : 0,
      now
    );

  const created = db
    .prepare(
      `SELECT s.*, c.name AS company_name
       FROM sources s
       LEFT JOIN companies c ON c.id = s.company_id
       WHERE s.id = ?`
    )
    .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  return mapSourceRow(created);
}

export function updateSource(
  id: number,
  patch: {
    companyId?: number | null;
    ignored?: boolean;
    displayName?: string;
    applyToExistingTickets?: boolean;
  }
): SourceMapping | null {
  const existingRow = db.prepare('SELECT * FROM sources WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existingRow) return null;

  const companyId =
    patch.companyId !== undefined
      ? patch.companyId
      : (existingRow.company_id as number | null);
  const ignored = patch.ignored !== undefined ? (patch.ignored ? 1 : 0) : Number(existingRow.ignored);
  const displayName =
    patch.displayName !== undefined ? patch.displayName.trim() : String(existingRow.display_name);

  db.prepare(
    `UPDATE sources SET company_id = ?, ignored = ?, display_name = ? WHERE id = ?`
  ).run(companyId ?? null, ignored, displayName, id);

  if (patch.applyToExistingTickets && companyId) {
    const jid = String(existingRow.jid);
    const altJid = existingRow.alt_jid ? String(existingRow.alt_jid) : null;
    db.prepare(
      `UPDATE tickets
       SET company_id = ?, updated_at = ?
       WHERE company_id IS NULL AND (chat_jid = ? OR (? IS NOT NULL AND chat_jid = ?))`
    ).run(companyId, nowIso(), jid, altJid, altJid);
  }

  const updated = db
    .prepare(
      `SELECT s.*, c.name AS company_name
       FROM sources s
       LEFT JOIN companies c ON c.id = s.company_id
       WHERE s.id = ?`
    )
    .get(id) as Record<string, unknown>;
  return mapSourceRow(updated);
}

export function resolveCompanyForChat(
  chatJid: string,
  senderJid?: string | null,
  senderPhone?: string | null
): { company: Company | null; ignored: boolean } {
  // 1. Check the chat itself (either the group JID or the 1:1 contact)
  const chatSource = getSourceByJidOrAlias(chatJid, null, chatJid.endsWith('@g.us') ? null : senderPhone);
  if (chatSource?.ignored) {
    return { company: null, ignored: true };
  }
  if (chatSource?.companyId) {
    return { company: getCompanyById(chatSource.companyId), ignored: false };
  }

  // 2. If it's a group without a direct company mapping, fall back to the sender's individual mapping
  if (chatJid.endsWith('@g.us') && (senderJid || senderPhone)) {
    const senderSource = getSourceByJidOrAlias(senderJid || '', null, senderPhone);
    if (senderSource?.ignored) {
      return { company: null, ignored: true };
    }
    if (senderSource?.companyId) {
      return { company: getCompanyById(senderSource.companyId), ignored: false };
    }
  }

  return { company: null, ignored: false };
}

// --- Messages ---

function mapMessageRow(r: Record<string, unknown>): RawMessage {
  return {
    id: Number(r.id),
    waMessageId: String(r.wa_message_id),
    chatJid: String(r.chat_jid),
    chatName: String(r.chat_name ?? ''),
    isGroup: Boolean(r.is_group),
    senderJid: String(r.sender_jid ?? ''),
    senderPhone: r.sender_phone ? String(r.sender_phone) : null,
    senderName: String(r.sender_name ?? ''),
    body: String(r.body ?? ''),
    mediaType: (r.media_type as MediaType) || 'text',
    mediaPath: r.media_path ? String(r.media_path) : null,
    mediaMime: r.media_mime ? String(r.media_mime) : null,
    status: r.status as MessageStatus,
    ticketId: r.ticket_id !== null && r.ticket_id !== undefined ? Number(r.ticket_id) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
    receivedAt: String(r.received_at),
  };
}

export function insertMessageIfNew(input: {
  waMessageId: string;
  chatJid: string;
  chatName: string;
  isGroup: boolean;
  senderJid: string;
  senderPhone: string | null;
  senderName: string;
  body: string;
  mediaType: MediaType;
  mediaPath?: string | null;
  mediaMime?: string | null;
  status?: MessageStatus;
  receivedAt?: string;
}): RawMessage | null {
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO messages (
        wa_message_id, chat_jid, chat_name, is_group,
        sender_jid, sender_phone, sender_name, body,
        media_type, media_path, media_mime, status, received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.waMessageId,
      input.chatJid,
      input.chatName,
      input.isGroup ? 1 : 0,
      input.senderJid,
      input.senderPhone,
      input.senderName,
      input.body,
      input.mediaType,
      input.mediaPath ?? null,
      input.mediaMime ?? null,
      input.status ?? 'pending',
      input.receivedAt ?? nowIso()
    );

  if (Number(res.changes) === 0) return null;

  const row = db
    .prepare('SELECT * FROM messages WHERE id = ?')
    .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  return mapMessageRow(row);
}

export function getPendingMessagesForChat(chatJid: string): RawMessage[] {
  const rows = db
    .prepare(
      `SELECT * FROM messages
       WHERE chat_jid = ? AND status = 'pending'
       ORDER BY received_at ASC, id ASC`
    )
    .all(chatJid) as Array<Record<string, unknown>>;
  return rows.map(mapMessageRow);
}

export function getPendingChatJids(): string[] {
  const rows = db
    .prepare(`SELECT DISTINCT chat_jid FROM messages WHERE status = 'pending'`)
    .all() as Array<{ chat_jid: string }>;
  return rows.map((r) => r.chat_jid);
}

export function markMessagesStatus(
  ids: number[],
  status: MessageStatus,
  ticketId?: number | null,
  errorMessage?: string | null
): void {
  if (ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(',');
  db.prepare(
    `UPDATE messages
     SET status = ?, ticket_id = COALESCE(?, ticket_id), error_message = ?
     WHERE id IN (${placeholders})`
  ).run(status, ticketId ?? null, errorMessage ?? null, ...ids);
}

export function retryFailedMessages(): string[] {
  const rows = db
    .prepare(`SELECT DISTINCT chat_jid FROM messages WHERE status = 'failed'`)
    .all() as Array<{ chat_jid: string }>;
  db.prepare(`UPDATE messages SET status = 'pending', error_message = NULL WHERE status = 'failed'`).run();
  return rows.map((r) => r.chat_jid);
}

export function listRecentMessages(limit = 50): RawMessage[] {
  const rows = db
    .prepare(`SELECT * FROM messages ORDER BY received_at DESC, id DESC LIMIT ?`)
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map(mapMessageRow);
}

// --- Tickets ---

function mapTicketRow(r: Record<string, unknown>): Ticket {
  return {
    id: Number(r.id),
    title: String(r.title),
    summary: String(r.summary),
    type: r.type as TicketType,
    priority: r.priority as TicketPriority,
    status: r.status as TicketStatus,
    companyId: r.company_id !== null && r.company_id !== undefined ? Number(r.company_id) : null,
    companyName: r.company_name ? String(r.company_name) : 'Sin asignar',
    detectedCompany: r.detected_company ? String(r.detected_company) : null,
    chatJid: String(r.chat_jid),
    chatName: String(r.chat_name ?? ''),
    isGroup: Boolean(r.is_group),
    senderName: String(r.sender_name ?? ''),
    senderPhone: r.sender_phone ? String(r.sender_phone) : null,
    aiReasoning: String(r.ai_reasoning ?? ''),
    classificationConfidence:
      r.classification_confidence !== null && r.classification_confidence !== undefined
        ? Number(r.classification_confidence)
        : null,
    priorityConfidence:
      r.priority_confidence !== null && r.priority_confidence !== undefined
        ? Number(r.priority_confidence)
        : null,
    confidenceReviewed: Boolean(r.confidence_reviewed),
    manualClassificationLock: Boolean(r.manual_classification_lock),
    internalNotes: String(r.internal_notes ?? ''),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    messageCount: r.message_count !== undefined ? Number(r.message_count) : undefined,
  };
}

export function listTickets(filters?: {
  status?: string;
  priority?: string;
  type?: string;
  companyId?: string;
  search?: string;
}): Ticket[] {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.status && filters.status !== 'all') {
    if (filters.status === 'active') {
      where.push(`t.status IN ('nuevo', 'en_progreso')`);
    } else {
      where.push('t.status = ?');
      params.push(filters.status);
    }
  }
  if (filters?.priority && filters.priority !== 'all') {
    where.push('t.priority = ?');
    params.push(filters.priority);
  }
  if (filters?.type && filters.type !== 'all') {
    where.push('t.type = ?');
    params.push(filters.type);
  }
  if (filters?.companyId && filters.companyId !== 'all') {
    if (filters.companyId === 'unassigned') {
      where.push('t.company_id IS NULL');
    } else {
      where.push('t.company_id = ?');
      params.push(Number(filters.companyId));
    }
  }
  if (filters?.search && filters.search.trim()) {
    const q = `%${filters.search.trim()}%`;
    where.push(
      `(t.title LIKE ? OR t.summary LIKE ? OR t.sender_name LIKE ? OR t.chat_name LIKE ? OR COALESCE(c.name, '') LIKE ? OR COALESCE(t.detected_company, '') LIKE ?)`
    );
    params.push(q, q, q, q, q, q);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT
        t.*,
        c.name AS company_name,
        (SELECT COUNT(*) FROM messages m WHERE m.ticket_id = t.id) AS message_count
      FROM tickets t
      LEFT JOIN companies c ON c.id = t.company_id
      ${whereSql}
      ORDER BY
        CASE t.status WHEN 'nuevo' THEN 0 WHEN 'en_progreso' THEN 1 WHEN 'resuelto' THEN 2 ELSE 3 END ASC,
        CASE t.priority WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END ASC,
        t.updated_at DESC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapTicketRow);
}

export function getTicketWithMessages(id: number): Ticket | null {
  const row = db
    .prepare(
      `SELECT t.*, c.name AS company_name
       FROM tickets t
       LEFT JOIN companies c ON c.id = t.company_id
       WHERE t.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;

  const ticket = mapTicketRow(row);
  const msgRows = db
    .prepare(`SELECT * FROM messages WHERE ticket_id = ? ORDER BY received_at ASC, id ASC`)
    .all(id) as Array<Record<string, unknown>>;
  ticket.messages = msgRows.map(mapMessageRow);
  ticket.messageCount = ticket.messages.length;
  return ticket;
}

export interface DedupeCandidateTicket {
  ticket: Ticket;
  matchTier: 'same_person' | 'same_company';
}

/**
 * Returns open tickets that might be duplicates of an incoming message batch,
 * prioritized strictly as:
 *   1. Same person or same chat (highest priority)
 *   2. Same company (second priority)
 */
export function getDedupeCandidateTickets(params: {
  chatJid: string;
  senderPhone?: string | null;
  senderName?: string | null;
  companyId?: number | null;
  limit?: number;
}): DedupeCandidateTicket[] {
  const limit = params.limit ?? 12;
  const cleanPhone = params.senderPhone?.trim() || null;
  const cleanName = params.senderName?.trim().toLowerCase() || null;
  const companyId = params.companyId ?? null;

  const samePersonRows = db
    .prepare(
      `SELECT t.*, c.name AS company_name
       FROM tickets t
       LEFT JOIN companies c ON c.id = t.company_id
       WHERE t.status IN ('nuevo', 'en_progreso')
         AND (
           t.chat_jid = ?
           OR (? IS NOT NULL AND t.sender_phone = ?)
           OR (? IS NOT NULL AND ? IS NOT NULL AND t.company_id = ? AND LOWER(TRIM(t.sender_name)) = ?)
         )
       ORDER BY t.updated_at DESC
       LIMIT ?`
    )
    .all(
      params.chatJid,
      cleanPhone,
      cleanPhone,
      companyId,
      cleanName,
      companyId,
      cleanName,
      limit
    ) as Array<Record<string, unknown>>;

  const seenIds = new Set<number>();
  const candidates: DedupeCandidateTicket[] = [];

  for (const r of samePersonRows) {
    const t = mapTicketRow(r);
    seenIds.add(t.id);
    candidates.push({ ticket: t, matchTier: 'same_person' });
  }

  if (companyId && candidates.length < limit) {
    const remaining = limit - candidates.length;
    const sameCompanyRows = db
      .prepare(
        `SELECT t.*, c.name AS company_name
         FROM tickets t
         LEFT JOIN companies c ON c.id = t.company_id
         WHERE t.status IN ('nuevo', 'en_progreso')
           AND t.company_id = ?
         ORDER BY t.updated_at DESC
         LIMIT ?`
      )
      .all(companyId, limit) as Array<Record<string, unknown>>;

    for (const r of sameCompanyRows) {
      const t = mapTicketRow(r);
      if (seenIds.has(t.id)) continue;
      seenIds.add(t.id);
      candidates.push({ ticket: t, matchTier: 'same_company' });
      if (candidates.length >= limit || candidates.length >= samePersonRows.length + remaining) {
        break;
      }
    }
  }

  return candidates;
}

export function getOpenTicketsForChat(chatJid: string): Ticket[] {
  return getDedupeCandidateTickets({ chatJid, limit: 5 }).map((c) => c.ticket);
}

const MERGE_PRIORITY_RANK: Record<TicketPriority, number> = {
  alta: 3,
  media: 2,
  baja: 1,
};

const MERGE_TYPE_RANK: Record<TicketType, number> = {
  bug: 4,
  soporte: 3,
  mejora: 2,
  consulta: 1,
};

/**
 * Atomically merges one or more secondary tickets into a primary ticket.
 * Moves all linked messages, preserves notes, keeps highest priority & most actionable type,
 * and deletes the merged secondary tickets.
 */
export function mergeTickets(primaryId: number, secondaryIds: number[]): Ticket | null {
  const uniqueSecondaryIds = Array.from(new Set(secondaryIds)).filter((id) => id !== primaryId);
  if (uniqueSecondaryIds.length === 0) {
    return getTicketWithMessages(primaryId);
  }

  const primary = getTicketWithMessages(primaryId);
  if (!primary) return null;

  const secondaries = uniqueSecondaryIds
    .map((id) => getTicketWithMessages(id))
    .filter((t): t is Ticket => Boolean(t));

  if (secondaries.length === 0) return primary;

  let nextPriority: TicketPriority = primary.priority;
  let nextType: TicketType = primary.type;
  let nextCompanyId: number | null = primary.companyId;
  const summaryParts = [primary.summary.trim()].filter(Boolean);
  const noteParts = [primary.internalNotes.trim()].filter(Boolean);

  for (const sec of secondaries) {
    if (MERGE_PRIORITY_RANK[sec.priority] > MERGE_PRIORITY_RANK[nextPriority]) {
      nextPriority = sec.priority;
    }
    if ((MERGE_TYPE_RANK[sec.type] ?? 0) > (MERGE_TYPE_RANK[nextType] ?? 0)) {
      nextType = sec.type;
    }
    if (!nextCompanyId && sec.companyId) {
      nextCompanyId = sec.companyId;
    }
    const secSummary = sec.summary.trim();
    if (secSummary && !summaryParts.some((p) => p.includes(secSummary))) {
      summaryParts.push(`[Fusionado de #${sec.id} · ${sec.senderName}]: ${secSummary}`);
    }
    if (sec.internalNotes.trim()) {
      noteParts.push(`[Notas de #${sec.id}]: ${sec.internalNotes.trim()}`);
    }
  }

  const mergedIdsText = secondaries.map((s) => `#${s.id}`).join(', ');
  const nextReasoning = primary.aiReasoning
    ? `${primary.aiReasoning} · Fusionado con ${mergedIdsText}`
    : `Fusionado con ${mergedIdsText}`;

  db.exec('BEGIN');
  try {
    const placeholders = secondaries.map(() => '?').join(',');
    const secIds = secondaries.map((s) => s.id);

    // Move all raw WhatsApp messages from secondary tickets to primary ticket
    db.prepare(`UPDATE messages SET ticket_id = ? WHERE ticket_id IN (${placeholders})`).run(
      primary.id,
      ...secIds
    );

    // Update primary ticket metadata
    db.prepare(
      `UPDATE tickets
       SET type = ?, priority = ?, company_id = ?, summary = ?, internal_notes = ?, ai_reasoning = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextType,
      nextPriority,
      nextCompanyId,
      summaryParts.join('\n\n'),
      noteParts.join('\n'),
      nextReasoning,
      nowIso(),
      primary.id
    );

    // Remove absorbed secondary tickets
    db.prepare(`DELETE FROM tickets WHERE id IN (${placeholders})`).run(...secIds);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getTicketWithMessages(primary.id);
}

export function createTicket(input: {
  title: string;
  summary: string;
  type: TicketType;
  priority: TicketPriority;
  companyId: number | null;
  detectedCompany: string | null;
  chatJid: string;
  chatName: string;
  isGroup: boolean;
  senderName: string;
  senderPhone: string | null;
  aiReasoning: string;
  classificationConfidence?: number | null;
  priorityConfidence?: number | null;
}): Ticket {
  const now = nowIso();
  const res = db
    .prepare(
      `INSERT INTO tickets (
        title, summary, type, priority, status,
        company_id, detected_company,
        chat_jid, chat_name, is_group,
        sender_name, sender_phone, ai_reasoning,
        classification_confidence, priority_confidence,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'nuevo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.title,
      input.summary,
      input.type,
      input.priority,
      input.companyId,
      input.detectedCompany,
      input.chatJid,
      input.chatName,
      input.isGroup ? 1 : 0,
      input.senderName,
      input.senderPhone,
      input.aiReasoning,
      input.classificationConfidence ?? null,
      input.priorityConfidence ?? null,
      now,
      now
    );
  return getTicketWithMessages(Number(res.lastInsertRowid))!;
}

export function updateTicket(
  id: number,
  patch: {
    title?: string;
    summary?: string;
    type?: TicketType;
    priority?: TicketPriority;
    status?: TicketStatus;
    companyId?: number | null;
    internalNotes?: string;
    aiReasoning?: string;
    classificationConfidence?: number | null;
    priorityConfidence?: number | null;
    confidenceReviewed?: boolean;
    manualClassificationLock?: boolean;
  }
): Ticket | null {
  const existing = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return null;

  db.prepare(
    `UPDATE tickets SET
      title = ?,
      summary = ?,
      type = ?,
      priority = ?,
      status = ?,
      company_id = ?,
      internal_notes = ?,
      ai_reasoning = ?,
      classification_confidence = ?,
      priority_confidence = ?,
      confidence_reviewed = ?,
      manual_classification_lock = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    patch.title !== undefined ? patch.title.trim() : String(existing.title),
    patch.summary !== undefined ? patch.summary.trim() : String(existing.summary),
    patch.type !== undefined ? patch.type : String(existing.type),
    patch.priority !== undefined ? patch.priority : String(existing.priority),
    patch.status !== undefined ? patch.status : String(existing.status),
    patch.companyId !== undefined ? patch.companyId : (existing.company_id as number | null),
    patch.internalNotes !== undefined ? patch.internalNotes : String(existing.internal_notes ?? ''),
    patch.aiReasoning !== undefined ? patch.aiReasoning : String(existing.ai_reasoning ?? ''),
    patch.classificationConfidence !== undefined
      ? patch.classificationConfidence
      : (existing.classification_confidence as number | null),
    patch.priorityConfidence !== undefined
      ? patch.priorityConfidence
      : (existing.priority_confidence as number | null),
    patch.confidenceReviewed !== undefined
      ? patch.confidenceReviewed
        ? 1
        : 0
      : Number(existing.confidence_reviewed ?? 0),
    patch.manualClassificationLock !== undefined
      ? patch.manualClassificationLock
        ? 1
        : 0
      : Number(existing.manual_classification_lock ?? 0),
    nowIso(),
    id
  );

  return getTicketWithMessages(id);
}

export function deleteTicket(id: number): boolean {
  const res = db.prepare('DELETE FROM tickets WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function getDashboardStats(): DashboardStats {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const row = db
    .prepare(
      `SELECT
        SUM(CASE WHEN status IN ('nuevo', 'en_progreso') THEN 1 ELSE 0 END) AS total_open,
        SUM(CASE WHEN status IN ('nuevo', 'en_progreso') AND priority = 'alta' THEN 1 ELSE 0 END) AS high_open,
        SUM(CASE WHEN status IN ('nuevo', 'en_progreso') AND type = 'bug' THEN 1 ELSE 0 END) AS bugs_open,
        SUM(CASE WHEN status IN ('nuevo', 'en_progreso') AND type = 'soporte' THEN 1 ELSE 0 END) AS soporte_open,
        SUM(CASE WHEN status IN ('nuevo', 'en_progreso') AND type = 'mejora' THEN 1 ELSE 0 END) AS mejoras_open,
        SUM(CASE WHEN status IN ('nuevo', 'en_progreso') AND type = 'consulta' THEN 1 ELSE 0 END) AS consultas_open,
        SUM(CASE WHEN status IN ('nuevo', 'en_progreso') AND company_id IS NULL THEN 1 ELSE 0 END) AS unassigned_open,
        SUM(CASE WHEN status = 'resuelto' AND updated_at >= ? THEN 1 ELSE 0 END) AS resolved_today
      FROM tickets`
    )
    .get(todayStart.toISOString()) as Record<string, unknown>;

  const queueRow = db
    .prepare(`SELECT COUNT(*) AS pending_queue FROM messages WHERE status IN ('pending', 'processing')`)
    .get() as { pending_queue: number };

  const ignoredRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM ignored_examples`)
    .get() as { cnt: number };

  return {
    totalOpen: Number(row.total_open ?? 0),
    highPriorityOpen: Number(row.high_open ?? 0),
    bugsOpen: Number(row.bugs_open ?? 0),
    soporteOpen: Number(row.soporte_open ?? 0),
    mejorasOpen: Number(row.mejoras_open ?? 0),
    consultasOpen: Number(row.consultas_open ?? 0),
    unassignedOpen: Number(row.unassigned_open ?? 0),
    resolvedToday: Number(row.resolved_today ?? 0),
    pendingQueue: Number(queueRow.pending_queue ?? 0),
    ignoredExamplesCount: Number(ignoredRow.cnt ?? 0),
  };
}

// --- Ignored Examples ("No es un ticket" feedback repository) ---

export function normalizeTextForMatching(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapIgnoredExampleRow(r: Record<string, unknown>): IgnoredExample {
  return {
    id: Number(r.id),
    sampleText: String(r.sample_text),
    normalizedText: String(r.normalized_text),
    reason: String(r.reason ?? ''),
    chatJid: r.chat_jid ? String(r.chat_jid) : null,
    chatName: String(r.chat_name ?? ''),
    sourceTicketId:
      r.source_ticket_id !== null && r.source_ticket_id !== undefined
        ? Number(r.source_ticket_id)
        : null,
    matchCount: Number(r.match_count ?? 0),
    createdAt: String(r.created_at),
  };
}

export function listIgnoredExamples(limit = 100): IgnoredExample[] {
  const rows = db
    .prepare(`SELECT * FROM ignored_examples ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map(mapIgnoredExampleRow);
}

export function addIgnoredExample(input: {
  sampleText: string;
  reason?: string;
  chatJid?: string | null;
  chatName?: string;
  sourceTicketId?: number | null;
}): IgnoredExample {
  const cleanSample = input.sampleText.trim().slice(0, 800);
  const normalized = normalizeTextForMatching(cleanSample);
  if (!normalized) {
    throw new Error('El texto del ejemplo no puede estar vacío.');
  }

  const existing = db
    .prepare('SELECT * FROM ignored_examples WHERE normalized_text = ?')
    .get(normalized) as Record<string, unknown> | undefined;

  if (existing) {
    if (input.reason && input.reason.trim()) {
      db.prepare('UPDATE ignored_examples SET reason = ? WHERE id = ?').run(
        input.reason.trim(),
        Number(existing.id)
      );
    }
    const refreshed = db
      .prepare('SELECT * FROM ignored_examples WHERE id = ?')
      .get(Number(existing.id)) as Record<string, unknown>;
    return mapIgnoredExampleRow(refreshed);
  }

  const res = db
    .prepare(
      `INSERT INTO ignored_examples (
        sample_text, normalized_text, reason, chat_jid, chat_name, source_ticket_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      cleanSample,
      normalized,
      (input.reason ?? '').trim(),
      input.chatJid ?? null,
      (input.chatName ?? '').trim(),
      input.sourceTicketId ?? null,
      nowIso()
    );

  const created = db
    .prepare('SELECT * FROM ignored_examples WHERE id = ?')
    .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  return mapIgnoredExampleRow(created);
}

export function incrementIgnoredExampleMatch(id: number): void {
  db.prepare('UPDATE ignored_examples SET match_count = match_count + 1 WHERE id = ?').run(id);
}

export function deleteIgnoredExample(id: number): boolean {
  const res = db.prepare('DELETE FROM ignored_examples WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function markTicketAsNotATicket(
  ticketId: number,
  reason?: string
): { ticket: Ticket; example: IgnoredExample } | null {
  const ticket = getTicketWithMessages(ticketId);
  if (!ticket) return null;

  const messageBodies = (ticket.messages || [])
    .map((m) => m.body.trim())
    .filter((b) => b && b !== '(Nota de voz)' && b !== '(Imagen adjunta)');

  const sampleText =
    messageBodies.length > 0 ? messageBodies.join('\n') : ticket.summary || ticket.title;

  const example = addIgnoredExample({
    sampleText,
    reason: reason?.trim() || 'Marcado por el usuario como no es un ticket',
    chatJid: ticket.chatJid,
    chatName: ticket.chatName,
    sourceTicketId: ticket.id,
  });

  const updated = updateTicket(ticket.id, {
    status: 'descartado',
    internalNotes: reason?.trim()
      ? `${ticket.internalNotes ? `${ticket.internalNotes}\n` : ''}[No es ticket] ${reason.trim()}`
      : ticket.internalNotes,
  })!;

  return { ticket: updated, example };
}
