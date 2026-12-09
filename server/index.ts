import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { envConfig } from './config.js';
import {
  addIgnoredExample,
  createCompany,
  deleteCompany,
  deleteIgnoredExample,
  deleteTicket,
  getDashboardStats,
  getPublicSettings,
  getTicketWithMessages,
  insertMessageIfNew,
  listCompanies,
  listIgnoredExamples,
  listRecentMessages,
  listSources,
  listTickets,
  markTicketAsNotATicket,
  mergeTickets,
  updateCompany,
  updateSettings,
  updateSource,
  updateTicket,
  upsertSource,
} from './db.js';
import { benchmarkTicketThinkingLevels } from './classifier.js';
import { eventBus, type ServerEvent } from './events.js';
import { messageQueue } from './queue.js';
import { whatsappService } from './whatsapp.js';
import type {
  RawMessage,
  ThinkingLevel,
  TicketPriority,
  TicketStatus,
  TicketType,
} from '../shared/types.js';

const app = express();

app.use(cors());
app.use(express.json({ limit: '2mb' }));

// --- Health & Stats ---

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    whatsapp: whatsappService.getState().status,
    stats: getDashboardStats(),
  });
});

app.get('/api/stats', (_req, res) => {
  res.json(getDashboardStats());
});

// --- Server-Sent Events (Real-time updates to Dashboard) ---

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (event: ServerEvent) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  send({
    type: 'whatsapp:state',
    payload: whatsappService.getState(),
    timestamp: new Date().toISOString(),
  });

  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  eventBus.on('event', send);

  req.on('close', () => {
    clearInterval(keepAlive);
    eventBus.off('event', send);
  });
});

// --- WhatsApp Connection Controls ---

app.get('/api/whatsapp/state', (_req, res) => {
  res.json(whatsappService.getState());
});

app.post('/api/whatsapp/connect', async (_req, res) => {
  void whatsappService.connect({ cleanUnregistered: true });
  res.json(whatsappService.getState());
});

app.post('/api/whatsapp/pairing-code', async (req, res) => {
  const { phoneNumber } = req.body as { phoneNumber?: string };
  if (!phoneNumber) {
    return res.status(400).json({ error: 'Ingresa tu número de WhatsApp con código de país' });
  }
  try {
    const code = await whatsappService.requestPairingCode(phoneNumber);
    res.json({ code, state: whatsappService.getState() });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.post('/api/whatsapp/disconnect', async (_req, res) => {
  await whatsappService.disconnect();
  res.json(whatsappService.getState());
});

app.post('/api/whatsapp/logout', async (_req, res) => {
  await whatsappService.logout();
  res.json(whatsappService.getState());
});

// --- Tickets ---

app.get('/api/tickets', (req, res) => {
  const tickets = listTickets({
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
    type: typeof req.query.type === 'string' ? req.query.type : undefined,
    companyId: typeof req.query.companyId === 'string' ? req.query.companyId : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
  });
  res.json(tickets);
});

app.post('/api/tickets/merge', async (req, res) => {
  const { primaryId, secondaryIds } = (req.body || {}) as {
    primaryId?: number;
    secondaryIds?: number[];
  };
  if (
    typeof primaryId !== 'number' ||
    !Array.isArray(secondaryIds) ||
    secondaryIds.length === 0
  ) {
    return res
      .status(400)
      .json({ error: 'Selecciona un ticket principal y al menos uno para fusionar' });
  }
  try {
    const merged = mergeTickets(
      primaryId,
      secondaryIds.map((n) => Number(n)).filter((n) => Number.isFinite(n))
    );
    if (!merged) return res.status(404).json({ error: 'Ticket principal no encontrado' });
    const refined =
      (await messageQueue.consolidateAndClassifyTicket(merged.id, {
        routingNote: `Fusionado con ${secondaryIds.map((id) => `#${id}`).join(', ')}`,
      })) || merged;
    eventBus.broadcast('ticket:updated', refined);
    eventBus.broadcast('ticket:deleted', { mergedInto: primaryId, ids: secondaryIds });
    res.json(refined);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.post('/api/tickets/:id/regenerate-summary', async (req, res) => {
  const id = Number(req.params.id);
  const { reclassify } = (req.body || {}) as { reclassify?: boolean };
  try {
    const updated = await messageQueue.consolidateAndClassifyTicket(id, {
      forceSummary: true,
      overrideManualLock: Boolean(reclassify),
    });
    if (!updated) return res.status(404).json({ error: 'Ticket no encontrado' });
    eventBus.broadcast('ticket:updated', updated);
    res.json(updated);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.post('/api/tickets/reclassify-active', async (_req, res) => {
  try {
    const active = listTickets({ status: 'active' });
    const updated = [];
    for (const t of active) {
      if (t.manualClassificationLock) continue;
      const resTicket = await messageQueue.consolidateAndClassifyTicket(t.id, {
        skipSummary: true,
      });
      if (resTicket) {
        eventBus.broadcast('ticket:updated', resTicket);
        updated.push({
          id: resTicket.id,
          type: resTicket.type,
          priority: resTicket.priority,
          classPct:
            resTicket.classificationConfidence !== null
              ? Math.round(resTicket.classificationConfidence * 100)
              : null,
          prioPct:
            resTicket.priorityConfidence !== null
              ? Math.round(resTicket.priorityConfidence * 100)
              : null,
          title: resTicket.title,
        });
      }
    }
    res.json({ ok: true, count: updated.length, tickets: updated });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.post('/api/tickets/:id/benchmark-thinking', async (req, res) => {
  const id = Number(req.params.id);
  const ticket = getTicketWithMessages(id);
  if (!ticket) return res.status(404).json({ error: 'Ticket no encontrado' });
  const body = (req.body || {}) as { model?: string; levels?: ThinkingLevel[] };
  try {
    const results = await benchmarkTicketThinkingLevels(ticket, {
      model: body.model,
      levels: body.levels,
    });
    res.json({ ticketId: id, results });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.get('/api/tickets/:id', (req, res) => {
  const id = Number(req.params.id);
  const ticket = getTicketWithMessages(id);
  if (!ticket) return res.status(404).json({ error: 'Ticket no encontrado' });
  res.json(ticket);
});

app.patch('/api/tickets/:id', (req, res) => {
  const id = Number(req.params.id);
  const body = req.body as {
    title?: string;
    summary?: string;
    type?: TicketType;
    priority?: TicketPriority;
    status?: TicketStatus;
    companyId?: number | null;
    internalNotes?: string;
    confidenceReviewed?: boolean;
    manualClassificationLock?: boolean;
  };

  // Automatically clear low-confidence alert & lock AI reclassification when user manually edits type or priority
  const manualEdited = body.type !== undefined || body.priority !== undefined;
  const patch = {
    ...body,
    ...(body.confidenceReviewed === undefined && manualEdited ? { confidenceReviewed: true } : {}),
    ...(body.manualClassificationLock === undefined && manualEdited
      ? { manualClassificationLock: true }
      : {}),
  };

  const updated = updateTicket(id, patch);
  if (!updated) return res.status(404).json({ error: 'Ticket no encontrado' });
  eventBus.broadcast('ticket:updated', updated);
  res.json(updated);
});

app.post('/api/tickets/:id/not-a-ticket', (req, res) => {
  const id = Number(req.params.id);
  const { reason } = (req.body || {}) as { reason?: string };
  try {
    const result = markTicketAsNotATicket(id, reason);
    if (!result) return res.status(404).json({ error: 'Ticket no encontrado' });
    eventBus.broadcast('ticket:updated', result.ticket);
    eventBus.broadcast('ignored-example:updated', result.example);
    res.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.delete('/api/tickets/:id', (req, res) => {
  const id = Number(req.params.id);
  const ok = deleteTicket(id);
  if (!ok) return res.status(404).json({ error: 'Ticket no encontrado' });
  eventBus.broadcast('ticket:deleted', { id });
  res.json({ ok: true });
});

// --- Ignored Examples ("No es un ticket" repository) ---

app.get('/api/ignored-examples', (_req, res) => {
  res.json(listIgnoredExamples(200));
});

app.post('/api/ignored-examples', (req, res) => {
  const body = req.body as { sampleText?: string; reason?: string };
  if (!body.sampleText || !body.sampleText.trim()) {
    return res.status(400).json({ error: 'Escribe el texto de ejemplo que no debe ser ticket' });
  }
  try {
    const example = addIgnoredExample({
      sampleText: body.sampleText,
      reason: body.reason,
    });
    eventBus.broadcast('ignored-example:updated', example);
    res.status(201).json(example);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.delete('/api/ignored-examples/:id', (req, res) => {
  const id = Number(req.params.id);
  const ok = deleteIgnoredExample(id);
  if (!ok) return res.status(404).json({ error: 'Ejemplo no encontrado' });
  eventBus.broadcast('ignored-example:updated', { deletedId: id });
  res.json({ ok: true });
});

// --- Companies ---

app.get('/api/companies', (_req, res) => {
  res.json(listCompanies());
});

app.post('/api/companies', (req, res) => {
  const body = req.body as {
    name?: string;
    notes?: string;
    defaultPriority?: TicketPriority | null;
  };
  if (!body.name || !body.name.trim()) {
    return res.status(400).json({ error: 'El nombre de la empresa es obligatorio' });
  }
  try {
    const company = createCompany({
      name: body.name,
      notes: body.notes,
      defaultPriority: body.defaultPriority ?? null,
    });
    eventBus.broadcast('company:updated', company);
    res.status(201).json(company);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE/i.test(msg)) {
      return res.status(409).json({ error: 'Ya existe una empresa con ese nombre' });
    }
    res.status(500).json({ error: msg });
  }
});

app.patch('/api/companies/:id', (req, res) => {
  const id = Number(req.params.id);
  const body = req.body as {
    name?: string;
    notes?: string;
    defaultPriority?: TicketPriority | null;
  };
  try {
    const updated = updateCompany(id, body);
    if (!updated) return res.status(404).json({ error: 'Empresa no encontrada' });
    eventBus.broadcast('company:updated', updated);
    res.json(updated);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

app.delete('/api/companies/:id', (req, res) => {
  const id = Number(req.params.id);
  const ok = deleteCompany(id);
  if (!ok) return res.status(404).json({ error: 'Empresa no encontrada' });
  eventBus.broadcast('company:updated', { deletedId: id });
  res.json({ ok: true });
});

// --- Sources (Groups & Contacts Mapping) ---

app.get('/api/sources', (_req, res) => {
  res.json(listSources());
});

app.patch('/api/sources/:id', (req, res) => {
  const id = Number(req.params.id);
  const body = req.body as {
    companyId?: number | null;
    ignored?: boolean;
    displayName?: string;
    applyToExistingTickets?: boolean;
  };
  const updated = updateSource(id, body);
  if (!updated) return res.status(404).json({ error: 'Chat/contacto no encontrado' });
  eventBus.broadcast('source:updated', updated);
  if (body.applyToExistingTickets) {
    eventBus.broadcast('ticket:updated');
  }
  res.json(updated);
});

// --- Messages & Queue ---

app.get('/api/messages', (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 60)));
  res.json(listRecentMessages(limit));
});

app.post('/api/messages/retry-failed', (_req, res) => {
  const count = messageQueue.retryAllFailed();
  res.json({ retriedChats: count });
});

// --- Simulator (Test incoming WhatsApp messages without scanning QR yet) ---

app.post('/api/simulate', async (req, res) => {
  const body = req.body as {
    senderName?: string;
    senderPhone?: string;
    chatName?: string;
    isGroup?: boolean;
    message?: string;
    messages?: string[];
  };

  const lines = Array.isArray(body.messages) && body.messages.length > 0
    ? body.messages.filter((m) => typeof m === 'string' && m.trim())
    : typeof body.message === 'string' && body.message.trim()
      ? [body.message.trim()]
      : [];

  if (lines.length === 0) {
    return res.status(400).json({ error: 'Escribe al menos un mensaje para simular' });
  }

  const isGroup = Boolean(body.isGroup);
  const cleanPhone = (body.senderPhone || '5215512345678').replace(/\D/g, '') || '5215512345678';
  const senderName = (body.senderName || 'Cliente Demo').trim();
  const chatName = isGroup
    ? (body.chatName || 'Grupo Soporte Demo').trim()
    : senderName;
  const slug = chatName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18) || 'demo';
  const chatJid = isGroup ? `sim_${slug}@g.us` : `${cleanPhone}@s.whatsapp.net`;
  const senderJid = `${cleanPhone}@s.whatsapp.net`;

  upsertSource({
    jid: chatJid,
    phone: isGroup ? null : cleanPhone,
    displayName: chatName,
    isGroup,
  });

  if (isGroup) {
    upsertSource({
      jid: senderJid,
      phone: cleanPhone,
      displayName: senderName,
      isGroup: false,
    });
  }

  const inserted: RawMessage[] = [];
  for (let i = 0; i < lines.length; i++) {
    const saved = insertMessageIfNew({
      waMessageId: `sim-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
      chatJid,
      chatName,
      isGroup,
      senderJid,
      senderPhone: cleanPhone,
      senderName,
      body: lines[i].trim(),
      mediaType: 'text',
    });
    if (saved) inserted.push(saved);
  }

  eventBus.broadcast('source:updated');
  await messageQueue.flushChatNow(chatJid);

  const recent = listRecentMessages(lines.length + 5).filter((m) =>
    inserted.some((ins) => ins.id === m.id)
  );
  res.json({ ok: true, chatJid, messages: recent });
});

// --- Settings ---

app.get('/api/settings', (_req, res) => {
  res.json(getPublicSettings());
});

app.patch('/api/settings', (req, res) => {
  const body = req.body as {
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
  };
  const updated = updateSettings(body);
  eventBus.broadcast('settings:updated', updated);
  // If user just configured an API key, automatically retry previously failed messages
  if (typeof body.geminiApiKey === 'string' && body.geminiApiKey.trim()) {
    messageQueue.retryAllFailed();
  }
  res.json(updated);
});

// --- Downloaded Media (Voice notes / Images) ---

app.get('/api/media/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename);
  const fullPath = path.join(envConfig.mediaDir, safeName);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'Archivo no encontrado' });
  }
  res.sendFile(fullPath);
});

// --- Serve compiled frontend in production (`npm start`) ---

const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// --- Boot ---

app.listen(envConfig.port, '127.0.0.1', () => {
  console.log(`\n🚀 Auto-Tickets API escuchando en http://127.0.0.1:${envConfig.port}`);
  console.log(`📁 Datos locales en: ${envConfig.dataDir}`);

  messageQueue.recoverPending();

  if (whatsappService.hasSavedSession()) {
    console.log('📱 Sesión previa de WhatsApp detectada. Reconectando automáticamente...');
    void whatsappService.connect();
  } else {
    console.log('📱 Sin sesión de WhatsApp aún. Abre el tablero y escanea el código QR.');
  }
});
