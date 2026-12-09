# AGENTS.md — Guía para Agentes de Código en `auto-tickets`

Este archivo describe la arquitectura, invariantes críticos, comandos y convenciones de **Auto-Tickets** para que cualquier agente de código pueda modificar el proyecto sin romper flujos de WhatsApp, SQLite ni las APIs de Gemini.

---

## 1. Resumen del proyecto

**Auto-Tickets** es una aplicación local (Node.js 22 + TypeScript + React/Vite + SQLite nativo, sin Docker) que escucha mensajes entrantes de WhatsApp (chats 1:1 y grupos) en modo **estrictamente solo lectura**, agrupa mensajes seguidos (*debounce*), consolida el hilo en un ticket limpio y lo clasifica por **empresa**, **tipo** (`bug`, `soporte`, `mejora`, `consulta`) y **prioridad** (`alta`, `media`, `baja`).

---

## 2. Arquitectura del pipeline en 3 pasos

El procesamiento de mensajes vive en `server/queue.ts` y `server/classifier.ts`:

1. **Ingesta + Agrupación (`server/whatsapp.ts` → `server/queue.ts`):**
   * Recibe mensajes vía `@whiskeysockets/baileys` v7 (`messages.upsert`, `type === 'notify'`, ignorando `fromMe`, estados, newsletters y stickers).
   * Persiste inmediatamente en SQLite (`messages`) deduplicando por `wa_message_id` y espera `debounceSeconds` (default `20s`) para juntar mensajes seguidos del mismo chat.
2. **Paso 1 — Ruteo y Filtro (`routeIncomingBatch`):**
   * Pre-filtro local gratuito (saludos, `"ok"`, `"gracias"`, emojis) + coincidencia local (exacta o Jaccard ≥ 0.80) contra el repositorio `ignored_examples` ("No es un ticket").
   * Llama a **Gemini Decisions API** (`POST https://generativelanguage.googleapis.com/v1beta/decisions` con `gemini-decision-1`, **0 tokens de salida**) para decidir únicamente:
     * ¿Pertenece a algún ticket abierto candidato? (Orden estricto: **1° misma persona/chat**, **2° misma empresa**).
     * Si no pertenece: ¿amerita abrir un ticket nuevo o es `ruido`? (inyectando los últimos 20 ejemplos de `ignored_examples`).
     * Si el chat no está mapeado a una empresa: sugiere una empresa del catálogo.
   * Si es `ruido`, se detiene aquí sin consumir tokens del modelo redactor.
3. **Paso 2 — Consolidación (`generateTicketTitleAndSummary`):**
   * Crea el ticket o añade los nuevos mensajes al ticket existente.
   * Llama a la **Gemini Interactions API GA** (`ai.interactions.create` en `@google/genai` ≥ 3.8) con el modelo redactor configurado (por defecto `gemini-4-hydrogen`, con `generation_config.thinking_level` configurable) leyendo **TODOS** los mensajes + hasta 4 imágenes/audios del hilo para generar un `title` ejecutivo y una `summary` consolidada.
4. **Paso 3 — Clasificación del ticket consolidado (`classifyConsolidatedTicket`):**
   * Evalúa el **título + descripción ya consolidados** con `gemini-decision-1` (o Interactions API si el usuario eligió un modelo generativo) para asignar:
     * `type`: `bug` | `soporte` | `mejora` | `consulta`
     * `priority`: `alta` | `media` | `baja`
     * Certezas calibradas (`classificationConfidence`, `priorityConfidence`).
   * Respeta `manualClassificationLock`: si el usuario cambió manualmente tipo o prioridad en el UI, el Paso 3 no sobreescribe ese ajuste al llegar seguimientos.

---

## 3. Mapa de archivos clave

| Ruta | Responsabilidad |
| :--- | :--- |
| `shared/types.ts` | Tipos compartidos (`Ticket`, `Company`, `SourceMapping`, `IgnoredExample`, `ThinkingLevel`) y helpers oficiales de niveles de pensamiento por modelo (`getSupportedThinkingLevels`, `normalizeThinkingLevelForModel`). |
| `server/config.ts` | Carga `.env`, rutas de `DATA_DIR`, y defaults de configuración. |
| `server/db.ts` | Esquema SQLite (`node:sqlite` nativo de Node 22, modo WAL), migraciones seguras en caliente, consultas de deduplicación (`getDedupeCandidateTickets`), fusión atómica (`mergeTickets`) y repositorio `ignored_examples`. |
| `server/whatsapp.ts` | Cliente `@whiskeysockets/baileys` v7 de solo lectura, descarga local de audio/imágenes, resolución de nombres de grupo y alias `@lid`. |
| `server/classifier.ts` | Pre-filtros locales, Paso 1 (`routeIncomingBatch`), Paso 2 (`generateTicketTitleAndSummary`), Paso 3 (`classifyConsolidatedTicket`) y `benchmarkTicketThinkingLevels`. |
| `server/queue.ts` | Debouncer por `chat_jid`, reintentos con backoff en errores transitorios/429 y orquestación de los 3 pasos (`consolidateAndClassifyTicket`). |
| `server/index.ts` | API REST Express + SSE (`/api/events`) + servicio estático de `dist/` en producción (`npm start`). |
| `src/App.tsx` | Contenedor principal y suscripción SSE en tiempo real. |
| `src/components/TicketsView.tsx` | Tablero agrupable por Empresa o Prioridad, selección múltiple para fusionar, botón rápido "No es ticket" e indicador/filtro de baja certeza. |
| `src/components/TicketDrawer.tsx` | Detalle lateral de ticket, edición manual, fusión directa, reproductor de audio/visor de imágenes, regeneración IA y revisión de certeza. |
| `src/components/CompaniesView.tsx` | Catálogo de empresas y asignación/ignorado de grupos y contactos detectados. |
| `src/components/LearningView.tsx` | Pestaña **Filtro IA**: repositorio editable de mensajes "No es un ticket" y contador de bloqueos locales. |
| `src/components/WhatsAppView.tsx` | Vinculación por QR o código de 8 dígitos y log en vivo de mensajes/cola. |
| `src/components/SettingsView.tsx` | Configuración de API Key, modelos, `thinking_level`, umbral de baja certeza, estilo de redacción y simulador de pruebas. |

---

## 4. Reglas técnicas e invariantes obligatorios

### WhatsApp (`@whiskeysockets/baileys` v7)
* **SOLO LECTURA ESTRICTA:** Nunca agregues envíos automáticos de mensajes (`sock.sendMessage`) para proteger la cuenta de WhatsApp vinculada.
* **Sesión guardada:** En Baileys v7, un dispositivo vinculado tiene `creds.me.id` definido aunque `creds.registered` sea `false`. No cambies `hasSavedSession()` a validar solo `registered`.
* **Huella de navegador y versión:** Mantén `Browsers.macOS('Chrome')`, `makeCacheableSignalKeyStore` y `fetchLatestWaWebVersion()` con timeout + fallback a `DEFAULT_CONNECTION_CONFIG.version`.
* **Reinicio `515` (`restartRequired`):** Al escanear el QR, WhatsApp cierra el socket con código `515`; reconecta inmediatamente (~400 ms) sin borrar `wa-auth/`.
* **Soporte `@lid`:** WhatsApp puede enviar JIDs `@lid` en lugar de teléfonos; guarda y busca siempre por `jid`, `alt_jid` y `phone`.

### Gemini API (`@google/genai` ≥ 3.8.0)
* **Modelos actuales:** Usa `gemini-decision-1` (Decisions API, `POST /v1beta/decisions`), `gemini-4-hydrogen` o `gemini-3.5-flash-lite` (Interactions API GA, `ai.interactions.create`). **No** vuelvas a modelos legacy `gemini-2.5-*` o `gemini-2.0-*`.
* **Reglas de `gemini-4-hydrogen`:**
  * Niveles de pensamiento soportados: `low`, `medium`, `high` (default), `xhigh`. **Rechaza `minimal`** — pasa siempre por `normalizeThinkingLevelForModel()`.
  * **No envíes `temperature`, `top_p` ni `top_k`** en requests de Gemini 4.
  * En Interactions API `v1`, el input multimodal DEBE ir envuelto en un step `user_input`: `[{ type: 'user_input', content: [...] }]` (no un arreglo plano de bloques `image`/`audio`).

### SQLite y Datos Sensibles
* Usa exclusivamente `node:sqlite` (`DatabaseSync`, Node ≥ 22). No introduzcas Docker ni dependencias con compilación nativa innecesaria.
* **Nunca** hagas commit de `data/`, `.env`, `*.db*`, `wa-auth/`, capturas/audios de clientes ni credenciales reales.
* Toda modificación de esquema en `server/db.ts` debe ser compatible con bases ya existentes (migración segura sin pérdida de IDs ni foreign keys).

---

## 5. Comandos de desarrollo y verificación

```bash
npm install          # Instala dependencias
npm run dev          # API (tsx watch :3001) + Vite (:5173) en paralelo
npm run typecheck    # Verificación estricta de TypeScript (tsc --noEmit)
npm run build        # Compila frontend en dist/ y corre tsc --noEmit
npm start            # Arranca servidor completo en http://127.0.0.1:3001
```

Antes de finalizar cambios:
1. Ejecuta `npm run build` y confirma salida `0` sin errores de TypeScript ni de Vite.
2. Si modificas `server/db.ts`, prueba la migración sobre un `DATA_DIR=/tmp/...` temporal antes de tocar `./data`.
