import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DEFAULT_CONNECTION_CONFIG,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import QRCode from 'qrcode';
import { envConfig } from './config.js';
import {
  getInternalSettings,
  insertMessageIfNew,
  upsertSource,
} from './db.js';
import { eventBus } from './events.js';
import { messageQueue } from './queue.js';
import type { MediaType, WhatsAppState } from '../shared/types.js';

const logger = pino({ level: 'silent' });

function extractPhoneFromJid(jid?: string | null): string | null {
  if (!jid) return null;
  if (!jid.endsWith('@s.whatsapp.net')) return null;
  const raw = jid.split('@')[0]?.split(':')[0] || '';
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 7 ? digits : null;
}

function getExtensionFromMime(mime?: string | null, fallback = 'bin'): string {
  if (!mime) return fallback;
  const clean = mime.split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
    'audio/wav': 'wav',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'application/pdf': 'pdf',
  };
  return map[clean] || fallback;
}

function unwrapMessageContent(msg: WAMessage['message']): NonNullable<WAMessage['message']> | null {
  if (!msg) return null;
  let current = msg;
  if (current.ephemeralMessage?.message) current = current.ephemeralMessage.message;
  if (current.viewOnceMessage?.message) current = current.viewOnceMessage.message;
  if (current.viewOnceMessageV2?.message) current = current.viewOnceMessageV2.message;
  if (current.documentWithCaptionMessage?.message) {
    current = current.documentWithCaptionMessage.message;
  }
  return current;
}

async function fetchVersionWithTimeout(timeoutMs = 5000): Promise<[number, number, number]> {
  try {
    const result = await Promise.race([
      fetchLatestWaWebVersion(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), timeoutMs)
      ),
    ]);
    if (result?.version) {
      return result.version;
    }
  } catch {
    // Fallback to Baileys built-in version
  }
  return DEFAULT_CONNECTION_CONFIG.version;
}

class WhatsAppService {
  private sock: WASocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private manualDisconnect = false;
  private groupNameCache = new Map<string, string>();
  private state: WhatsAppState = {
    status: 'disconnected',
    qrDataUrl: null,
    pairingCode: null,
    phoneNumber: null,
    userName: null,
    lastError: null,
  };

  getState(): WhatsAppState {
    return { ...this.state };
  }

  hasSavedSession(): boolean {
    const credsPath = path.join(envConfig.authDir, 'creds.json');
    if (!fs.existsSync(credsPath)) return false;
    try {
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as {
        registered?: boolean;
        me?: { id?: string };
      };
      return Boolean(parsed.me?.id || parsed.registered);
    } catch {
      return false;
    }
  }

  private setState(patch: Partial<WhatsAppState>) {
    this.state = { ...this.state, ...patch };
    eventBus.broadcast('whatsapp:state', this.getState());
  }

  async connect(options?: { cleanUnregistered?: boolean }): Promise<void> {
    if (
      this.sock &&
      (this.state.status === 'connected' ||
        this.state.status === 'connecting' ||
        this.state.status === 'qr')
    ) {
      return;
    }

    this.manualDisconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Clear stale unregistered credentials from any aborted previous QR scan
    if (options?.cleanUnregistered && !this.hasSavedSession()) {
      this.clearAuthDir();
    }

    this.setState({
      status: 'connecting',
      qrDataUrl: null,
      pairingCode: null,
      lastError: null,
    });

    try {
      fs.mkdirSync(envConfig.authDir, { recursive: true });
      const { state: authState, saveCreds } = await useMultiFileAuthState(envConfig.authDir);
      const version = await fetchVersionWithTimeout(5000);
      console.log(`[WhatsApp] Iniciando conexión con WA Web v${version.join('.')}`);

      const sock = makeWASocket({
        version,
        auth: {
          creds: authState.creds,
          keys: makeCacheableSignalKeyStore(authState.keys, logger),
        },
        logger,
        browser: Browsers.macOS('Chrome'),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        connectTimeoutMs: 60_000,
        defaultQueryTimeoutMs: 60_000,
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          console.log('[WhatsApp] Código QR listo para escanear');
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, {
              width: 280,
              margin: 2,
              color: { dark: '#18181b', light: '#ffffff' },
            });
            this.setState({
              status: 'qr',
              qrDataUrl,
              lastError: null,
            });
          } catch {
            this.setState({
              status: 'qr',
              qrDataUrl: null,
              lastError: 'No se pudo generar la imagen del código QR.',
            });
          }
        }

        if (connection === 'open') {
          const userId = sock.user?.id || '';
          const phone = userId.split(':')[0]?.split('@')[0] || null;
          console.log(`[WhatsApp] Conectado correctamente (${phone || 'sesión activa'})`);
          this.setState({
            status: 'connected',
            qrDataUrl: null,
            pairingCode: null,
            phoneNumber: phone,
            userName: sock.user?.name || null,
            lastError: null,
          });
        }

        if (connection === 'close') {
          const err = lastDisconnect?.error as Boom | undefined;
          const statusCode = err?.output?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;
          console.log(
            `[WhatsApp] Conexión cerrada (status=${statusCode ?? 'none'}, msg=${err?.message || ''})`
          );
          this.sock = null;

          if (this.manualDisconnect) {
            this.setState({
              status: 'disconnected',
              qrDataUrl: null,
              pairingCode: null,
              lastError: null,
            });
            return;
          }

          if (isLoggedOut) {
            this.clearAuthDir();
            this.setState({
              status: 'logged_out',
              qrDataUrl: null,
              pairingCode: null,
              phoneNumber: null,
              userName: null,
              lastError: 'La sesión fue cerrada o rechazada. Intenta vincular de nuevo.',
            });
            return;
          }

          // After scanning QR, WhatsApp always asks for an immediate restart (code 515)
          if (isRestartRequired) {
            this.setState({
              status: 'connecting',
              qrDataUrl: null,
              pairingCode: null,
              lastError: null,
            });
            this.reconnectTimer = setTimeout(() => {
              this.reconnectTimer = null;
              void this.connect();
            }, 400);
            return;
          }

          this.setState({
            status: 'connecting',
            qrDataUrl: null,
            lastError: `Conexión interrumpida (código ${statusCode ?? 'desconocido'}). Reconectando...`,
          });

          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            void this.connect();
          }, 3000);
        }
      });

      sock.ev.on('messages.upsert', async (event) => {
        if (event.type !== 'notify') return;

        for (const msg of event.messages) {
          try {
            await this.handleIncomingMessage(sock, msg);
          } catch (err) {
            console.error('[WhatsApp] Error handling message:', err);
          }
        }
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[WhatsApp] Error al iniciar conexión:', msg);
      this.sock = null;
      this.setState({
        status: 'disconnected',
        qrDataUrl: null,
        pairingCode: null,
        lastError: `Error al iniciar conexión: ${msg}`,
      });
    }
  }

  /** Alternative to QR: link with an 8-digit pairing code using phone number (country code + number) */
  async requestPairingCode(rawPhone: string): Promise<string> {
    const digits = rawPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      throw new Error('Ingresa el número completo con código de país (ej. 5215512345678).');
    }

    // Start a fresh clean session if not currently waiting for pairing
    if (!this.sock || this.state.status === 'disconnected' || this.state.status === 'logged_out') {
      await this.connect({ cleanUnregistered: true });
    }

    // Wait briefly until socket is ready to issue pairing code
    for (let i = 0; i < 20; i++) {
      if (this.sock && (this.state.status === 'qr' || this.state.status === 'connecting')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    if (!this.sock) {
      throw new Error('No se pudo inicializar el socket de WhatsApp. Intenta de nuevo.');
    }

    const code = await this.sock.requestPairingCode(digits);
    const formatted = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
    console.log(`[WhatsApp] Código de vinculación generado para +${digits}: ${formatted}`);
    this.setState({ pairingCode: formatted, lastError: null });
    return formatted;
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // ignore
      }
      this.sock = null;
    }
    this.setState({
      status: 'disconnected',
      qrDataUrl: null,
      pairingCode: null,
      lastError: null,
    });
  }

  async logout(): Promise<void> {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        try {
          this.sock.end(undefined);
        } catch {
          // ignore
        }
      }
      this.sock = null;
    }
    this.clearAuthDir();
    this.groupNameCache.clear();
    this.setState({
      status: 'disconnected',
      qrDataUrl: null,
      pairingCode: null,
      phoneNumber: null,
      userName: null,
      lastError: null,
    });
  }

  private clearAuthDir() {
    try {
      fs.rmSync(envConfig.authDir, { recursive: true, force: true });
      fs.mkdirSync(envConfig.authDir, { recursive: true });
    } catch {
      // ignore
    }
  }

  private async resolveGroupName(sock: WASocket, groupJid: string): Promise<string> {
    const cached = this.groupNameCache.get(groupJid);
    if (cached) return cached;
    try {
      const meta = await sock.groupMetadata(groupJid);
      if (meta?.subject) {
        this.groupNameCache.set(groupJid, meta.subject);
        return meta.subject;
      }
    } catch {
      // ignore
    }
    return groupJid;
  }

  private async handleIncomingMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const key = msg.key as WAMessage['key'] & {
      remoteJidAlt?: string;
      participantAlt?: string;
    };

    const chatJid = key.remoteJid;
    if (!chatJid) return;
    if (key.fromMe) return;
    if (chatJid === 'status@broadcast' || chatJid.endsWith('@newsletter')) return;

    const isGroup = chatJid.endsWith('@g.us');
    const settings = getInternalSettings();
    if (isGroup && !settings.listenGroups) return;

    const content = unwrapMessageContent(msg.message);
    if (!content) return;

    if (
      content.protocolMessage ||
      content.reactionMessage ||
      (content.senderKeyDistributionMessage &&
        !content.conversation &&
        !content.extendedTextMessage &&
        !content.audioMessage &&
        !content.imageMessage &&
        !content.documentMessage)
    ) {
      return;
    }

    let body = '';
    let mediaType: MediaType = 'text';
    let mediaMime: string | null = null;
    let mediaPath: string | null = null;

    if (content.conversation) {
      body = content.conversation;
    } else if (content.extendedTextMessage?.text) {
      body = content.extendedTextMessage.text;
    } else if (content.audioMessage) {
      mediaType = 'audio';
      mediaMime = content.audioMessage.mimetype || 'audio/ogg';
      body = '(Nota de voz)';
    } else if (content.imageMessage) {
      mediaType = 'image';
      mediaMime = content.imageMessage.mimetype || 'image/jpeg';
      body = content.imageMessage.caption || '(Imagen adjunta)';
    } else if (content.documentMessage) {
      mediaType = 'document';
      mediaMime = content.documentMessage.mimetype || 'application/octet-stream';
      const fileName = content.documentMessage.fileName || 'documento';
      body = content.documentMessage.caption
        ? `[Archivo: ${fileName}] ${content.documentMessage.caption}`
        : `[Archivo: ${fileName}]`;
    } else if (content.videoMessage) {
      mediaType = 'other';
      body = content.videoMessage.caption || '(Video adjunto)';
    } else if (content.stickerMessage) {
      return;
    } else {
      return;
    }

    const waMessageId = key.id || `${chatJid}-${Date.now()}`;

    if (mediaType === 'audio' || mediaType === 'image') {
      try {
        const buffer = (await downloadMediaMessage(
          msg,
          'buffer',
          {},
          { logger, reuploadRequest: sock.updateMediaMessage }
        )) as Buffer;

        if (buffer && buffer.length > 0 && buffer.length <= 8 * 1024 * 1024) {
          const ext = getExtensionFromMime(mediaMime, mediaType === 'audio' ? 'ogg' : 'jpg');
          const safeName = `${waMessageId.replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`;
          const targetPath = path.join(envConfig.mediaDir, safeName);
          fs.writeFileSync(targetPath, buffer);
          mediaPath = targetPath;
        }
      } catch (err) {
        console.warn('[WhatsApp] Could not download media:', err);
      }
    }

    const senderJid = isGroup ? key.participant || chatJid : chatJid;
    const altJid = isGroup ? key.participantAlt || null : key.remoteJidAlt || null;
    const senderPhone =
      extractPhoneFromJid(senderJid) || extractPhoneFromJid(altJid);
    const senderName = msg.pushName?.trim() || senderPhone || senderJid.split('@')[0];
    const chatName = isGroup ? await this.resolveGroupName(sock, chatJid) : senderName;

    upsertSource({
      jid: chatJid,
      altJid: isGroup ? null : altJid,
      phone: isGroup ? null : senderPhone,
      displayName: chatName,
      isGroup,
    });

    if (isGroup && senderJid && senderJid !== chatJid) {
      upsertSource({
        jid: senderJid,
        altJid,
        phone: senderPhone,
        displayName: senderName,
        isGroup: false,
      });
    }

    const tsSeconds = Number(msg.messageTimestamp || 0);
    const receivedAt =
      tsSeconds > 0 ? new Date(tsSeconds * 1000).toISOString() : new Date().toISOString();

    const saved = insertMessageIfNew({
      waMessageId,
      chatJid,
      chatName,
      isGroup,
      senderJid,
      senderPhone,
      senderName,
      body: body.trim(),
      mediaType,
      mediaPath,
      mediaMime,
      receivedAt,
    });

    if (saved) {
      eventBus.broadcast('message:received', saved);
      eventBus.broadcast('source:updated');
      messageQueue.scheduleChat(chatJid);
    }
  }
}

export const whatsappService = new WhatsAppService();
