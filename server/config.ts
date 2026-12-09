import path from 'node:path';
import fs from 'node:fs';
import dotenv from 'dotenv';

dotenv.config();

const dataDir = path.resolve(process.cwd(), process.env.DATA_DIR || './data');
const mediaDir = path.join(dataDir, 'media');
const authDir = path.join(dataDir, 'wa-auth');

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(mediaDir, { recursive: true });
fs.mkdirSync(authDir, { recursive: true });

export const envConfig = {
  port: Number(process.env.PORT || 3001),
  dataDir,
  mediaDir,
  authDir,
  dbPath: path.join(dataDir, 'auto-tickets.db'),
  defaultGeminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  defaultGeminiModel: (process.env.GEMINI_MODEL || 'gemini-decision-1').trim(),
  defaultGeminiThinkingLevel: (process.env.GEMINI_THINKING_LEVEL || 'low').trim(),
  defaultEnableAiSummary: (process.env.ENABLE_AI_SUMMARY ?? 'true').toLowerCase() !== 'false',
  defaultSummaryModel: (process.env.SUMMARY_MODEL || 'gemini-4-hydrogen').trim(),
  defaultSummaryThinkingLevel: (process.env.SUMMARY_THINKING_LEVEL || 'low').trim(),
  defaultSummaryPrompt: (
    process.env.SUMMARY_PROMPT ||
    'Redacta en español claro y ejecutivo. El título debe describir la acción o problema central en máximo 75 caracteres. La descripción debe consolidar todos los mensajes del hilo indicando: qué ocurrió o qué solicita el cliente, detalles/datos clave mencionados y cualquier actualización o urgencia.'
  ).trim(),
  defaultLowConfidenceThreshold: Math.min(
    95,
    Math.max(50, Number(process.env.LOW_CONFIDENCE_THRESHOLD || 70))
  ),
  defaultDebounceSeconds: Math.max(3, Number(process.env.DEBOUNCE_SECONDS || 20)),
  defaultListenGroups: (process.env.LISTEN_GROUPS ?? 'true').toLowerCase() !== 'false',
};
