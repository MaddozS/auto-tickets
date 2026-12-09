import {
  createTicket,
  getCompanyById,
  getDedupeCandidateTickets,
  getInternalSettings,
  getPendingChatJids,
  getPendingMessagesForChat,
  getTicketWithMessages,
  listCompanies,
  markMessagesStatus,
  resolveCompanyForChat,
  retryFailedMessages,
  updateTicket,
} from './db.js';
import {
  classifyConsolidatedTicket,
  findLexicallySimilarCandidate,
  generateTicketTitleAndSummary,
  MissingApiKeyError,
  RetryableAiError,
  routeIncomingBatch,
} from './classifier.js';
import { eventBus } from './events.js';

class MessageProcessingQueue {
  private timers = new Map<string, NodeJS.Timeout>();
  private inFlight = new Set<string>();
  private retryCounts = new Map<string, number>();

  /** Boot-time recovery: pick up any pending messages persisted before restart */
  recoverPending() {
    const jids = getPendingChatJids();
    for (const jid of jids) {
      this.scheduleChat(jid, 3000);
    }
  }

  /** Schedule (or reset debounce timer for) a chat */
  scheduleChat(chatJid: string, overrideDelayMs?: number) {
    const existing = this.timers.get(chatJid);
    if (existing) {
      clearTimeout(existing);
    }

    const delayMs =
      overrideDelayMs !== undefined
        ? overrideDelayMs
        : getInternalSettings().debounceSeconds * 1000;

    const timer = setTimeout(() => {
      this.timers.delete(chatJid);
      void this.processChat(chatJid);
    }, delayMs);

    this.timers.set(chatJid, timer);
    eventBus.broadcast('queue:updated', { chatJid });
  }

  /** Immediately flush a chat (used by simulator or manual retry) */
  async flushChatNow(chatJid: string): Promise<void> {
    const existing = this.timers.get(chatJid);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(chatJid);
    }
    await this.processChat(chatJid);
  }

  /** Retry all failed messages (e.g. after user adds their Gemini API key) */
  retryAllFailed(): number {
    const jids = retryFailedMessages();
    for (const jid of jids) {
      this.retryCounts.delete(jid);
      this.scheduleChat(jid, 500);
    }
    eventBus.broadcast('queue:updated', { retriedChats: jids.length });
    return jids.length;
  }

  private async processChat(chatJid: string): Promise<void> {
    if (this.inFlight.has(chatJid)) {
      this.scheduleChat(chatJid, 4000);
      return;
    }

    const batch = getPendingMessagesForChat(chatJid);
    if (batch.length === 0) return;

    this.inFlight.add(chatJid);
    const ids = batch.map((m) => m.id);
    markMessagesStatus(ids, 'processing');
    eventBus.broadcast('queue:updated', { chatJid, processing: ids.length });

    try {
      const latest = batch[batch.length - 1];
      const { company: mappedCompany, ignored } = resolveCompanyForChat(
        chatJid,
        latest.senderJid,
        latest.senderPhone
      );

      if (ignored) {
        markMessagesStatus(ids, 'ignored', null, 'Chat ignorado en el catálogo');
        this.retryCounts.delete(chatJid);
        return;
      }

      const allCompanies = listCompanies();
      const candidateTickets = getDedupeCandidateTickets({
        chatJid,
        senderPhone: latest.senderPhone,
        senderName: latest.senderName,
        companyId: mappedCompany?.id ?? null,
        limit: 12,
      });

      // =====================================================================
      // STEP 1: Route & Filter (Related open ticket vs New ticket vs Noise)
      // =====================================================================
      const routing = await routeIncomingBatch({
        messages: batch,
        mappedCompany,
        allCompanies,
        candidateTickets,
      });

      this.retryCounts.delete(chatJid);

      if (routing.action === 'ignore') {
        markMessagesStatus(ids, 'ignored', null, routing.routingReasoning || 'Descartado como ruido');
        eventBus.broadcast('queue:updated', { chatJid, ignored: ids.length });
        return;
      }

      // Resolve company ID: prefer explicit mapping, else match detectedCompany against catalog
      let resolvedCompanyId = mappedCompany?.id ?? null;
      if (!resolvedCompanyId && routing.detectedCompany) {
        const needle = routing.detectedCompany.toLowerCase();
        const found = allCompanies.find(
          (c) =>
            c.name.toLowerCase() === needle ||
            c.name.toLowerCase().includes(needle) ||
            needle.includes(c.name.toLowerCase())
        );
        if (found) resolvedCompanyId = found.id;
      }

      // If company was just inferred by AI, also run lexical dedupe against that company's open tickets
      let targetTicketId = routing.existingTicketId;
      if (!targetTicketId && !mappedCompany && resolvedCompanyId) {
        const companyCandidates = getDedupeCandidateTickets({
          chatJid,
          senderPhone: latest.senderPhone,
          senderName: latest.senderName,
          companyId: resolvedCompanyId,
          limit: 12,
        });
        const lateMatch = findLexicallySimilarCandidate(batch, companyCandidates);
        if (lateMatch) {
          targetTicketId = lateMatch.ticket.id;
        }
      }

      // Create or append messages to the target ticket first
      let isNewTicket = false;
      let ticketId: number;

      if (targetTicketId) {
        const target =
          candidateTickets.find((c) => c.ticket.id === targetTicketId)?.ticket ||
          getTicketWithMessages(targetTicketId);

        if (target) {
          const updatePrefix =
            latest.senderName && latest.senderName !== target.senderName
              ? `Actualización (${latest.senderName})`
              : 'Actualización';
          const fallbackSummary = `${target.summary}\n\n${updatePrefix}: ${routing.draftSummary}`;

          updateTicket(target.id, {
            summary: fallbackSummary,
            companyId: target.companyId ?? resolvedCompanyId,
          });
          markMessagesStatus(ids, 'processed', target.id, null);
          ticketId = target.id;
        } else {
          isNewTicket = true;
          const created = createTicket({
            title: routing.draftTitle,
            summary: routing.draftSummary,
            type: 'soporte',
            priority: mappedCompany?.defaultPriority || 'media',
            companyId: resolvedCompanyId,
            detectedCompany: routing.detectedCompany,
            chatJid,
            chatName: latest.chatName || latest.senderName || chatJid,
            isGroup: latest.isGroup,
            senderName: latest.senderName || 'Desconocido',
            senderPhone: latest.senderPhone,
            aiReasoning: routing.routingReasoning,
          });
          markMessagesStatus(ids, 'processed', created.id, null);
          ticketId = created.id;
        }
      } else {
        isNewTicket = true;
        const created = createTicket({
          title: routing.draftTitle,
          summary: routing.draftSummary,
          type: 'soporte',
          priority: mappedCompany?.defaultPriority || 'media',
          companyId: resolvedCompanyId,
          detectedCompany: routing.detectedCompany,
          chatJid,
          chatName: latest.chatName || latest.senderName || chatJid,
          isGroup: latest.isGroup,
          senderName: latest.senderName || 'Desconocido',
          senderPhone: latest.senderPhone,
          aiReasoning: routing.routingReasoning,
        });
        markMessagesStatus(ids, 'processed', created.id, null);
        ticketId = created.id;
      }

      // =====================================================================
      // STEP 2 & STEP 3: Consolidate Title/Description -> Classify Ticket
      // =====================================================================
      const finalTicket = await this.consolidateAndClassifyTicket(ticketId, {
        routingNote: routing.routingReasoning,
      });

      eventBus.broadcast(isNewTicket ? 'ticket:created' : 'ticket:updated', finalTicket);
    } catch (err: unknown) {
      if (err instanceof RetryableAiError) {
        const attempt = (this.retryCounts.get(chatJid) ?? 0) + 1;
        this.retryCounts.set(chatJid, attempt);
        if (attempt <= 4) {
          const backoffMs = Math.min(180_000, attempt * 30_000);
          markMessagesStatus(ids, 'pending', null, err.message);
          this.scheduleChat(chatJid, backoffMs);
        } else {
          markMessagesStatus(ids, 'failed', null, err.message);
        }
      } else if (err instanceof MissingApiKeyError) {
        markMessagesStatus(ids, 'failed', null, err.message);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        markMessagesStatus(ids, 'failed', null, msg.slice(0, 300));
      }
    } finally {
      this.inFlight.delete(chatJid);
      eventBus.broadcast('queue:updated', { chatJid });
      if (getPendingMessagesForChat(chatJid).length > 0 && !this.timers.has(chatJid)) {
        this.scheduleChat(chatJid);
      }
    }
  }

  /**
   * STEP 2 + STEP 3 combined:
   *  - Step 2: Consolidates title + description across ALL messages + images/audios routed to the ticket
   *  - Step 3: Classifies the consolidated ticket into type (bug/soporte/mejora/consulta) + priority (alta/media/baja)
   * Respects `manualClassificationLock` unless `overrideManualLock` is explicitly true.
   */
  async consolidateAndClassifyTicket(
    ticketId: number,
    options?: {
      forceSummary?: boolean;
      overrideManualLock?: boolean;
      routingNote?: string;
      skipSummary?: boolean;
    }
  ) {
    let ticket = getTicketWithMessages(ticketId);
    if (!ticket) return null;

    // STEP 2: Consolidate Title + Description
    if (!options?.skipSummary) {
      try {
        const draft = await generateTicketTitleAndSummary(ticket, {
          force: options?.forceSummary,
        });
        if (draft) {
          ticket =
            updateTicket(ticketId, {
              title: draft.title,
              summary: draft.summary,
            }) || ticket;
        }
      } catch (err) {
        if (options?.forceSummary) throw err;
        console.warn(
          `[Paso 2 · Consolidación] No se pudo redactar resumen para ticket #${ticketId}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    // STEP 3: Classify Type + Priority on the consolidated ticket
    if (!ticket.manualClassificationLock || options?.overrideManualLock) {
      try {
        const company = ticket.companyId ? getCompanyById(ticket.companyId) : null;
        const classified = await classifyConsolidatedTicket({
          ticket,
          company,
          routingNote: options?.routingNote,
        });

        ticket =
          updateTicket(ticketId, {
            type: classified.type,
            priority: classified.priority,
            classificationConfidence: classified.classificationConfidence,
            priorityConfidence: classified.priorityConfidence,
            aiReasoning: classified.reasoning,
            ...(options?.overrideManualLock ? { manualClassificationLock: false } : {}),
          }) || ticket;
      } catch (err) {
        console.warn(
          `[Paso 3 · Clasificación] No se pudo clasificar ticket #${ticketId}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    return ticket;
  }
}

export const messageQueue = new MessageProcessingQueue();
