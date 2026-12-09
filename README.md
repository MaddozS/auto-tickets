# Auto-Tickets · WhatsApp → Gemini → Tablero Local

Sistema **100% gratuito, local y sin Docker** para convertir automáticamente los mensajes entrantes de WhatsApp (chats privados **y grupos**) en tickets organizados por **empresa**, **tipo** y **prioridad** — manteniendo tu WhatsApp funcionando normalmente en tu teléfono.

---

## ¿Qué problema resuelve?

Cuando recibes solicitudes, reportes de fallos y dudas de múltiples clientes por chats y grupos de WhatsApp, es fácil perder peticiones entre saludos, capturas de pantalla y conversaciones fragmentadas.

**Auto-Tickets** se vincula como un dispositivo de **solo lectura** (estilo WhatsApp Web), escucha todos los mensajes entrantes, agrupa mensajes seguidos, descarta el ruido y construye un tablero web limpio donde ves exactamente qué requiere tu atención.

---

## Flujo inteligente en 3 pasos

```text
WhatsApp (chats 1:1 y grupos · solo lectura)
        │
        ▼  Agrupador (debounce configurable, default 20s)
┌─────────────────────────────────────────────────────────────┐
│ PASO 1 · Ruteo y Filtro — gemini-decision-1 (0 out tokens)  │
│  • Pre-filtro local + repositorio "No es un ticket"         │
│  • Compara con tickets abiertos (1° persona, 2° empresa)    │
│  • Decide: enlazar a ticket existente, crear nuevo o ruido  │
└───────────────────────────────┬─────────────────────────────┘
                                │ (si es ruido se detiene aquí)
                                ▼
┌─────────────────────────────────────────────────────────────┐
│ PASO 2 · Consolidación — gemini-4-hydrogen (Interactions)   │
│  • Lee TODOS los mensajes, imágenes y notas de voz del hilo │
│  • Redacta título ejecutivo + descripción consolidada       │
└───────────────────────────────┬─────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────┐
│ PASO 3 · Clasificación — gemini-decision-1 (0 out tokens)   │
│  • Evalúa el ticket ya limpio y consolidado                 │
│  • Asigna Tipo (Bug / Soporte / Mejora / Consulta)          │
│  • Asigna Prioridad (Alta / Media / Baja) + certezas (%)    │
└─────────────────────────────────────────────────────────────┘
```

---

## Características principales

* **Mantienes tu WhatsApp en el teléfono:** usa `@whiskeysockets/baileys` v7 como dispositivo vinculado (por código QR o código de 8 dígitos) en **modo estrictamente solo lectura** (nunca envía mensajes desde tu número).
* **Soporte completo de grupos y alias `@lid`:** asocia grupos completos o contactos individuales a cada empresa, o marca chats personales como ignorados.
* **Multimodal real:** descarga localmente notas de voz e imágenes de WhatsApp para que Gemini las analice y tú puedas reproducir audios o ver capturas directo en el ticket.
* **4 tipos de ticket:** `Bug`, `Soporte`, `Mejora` y `Consulta`, con prioridad `Alta`, `Media` y `Baja`.
* **Deduplicación automática + Fusión manual:** detecta si un mensaje pertenece a un ticket abierto (priorizando misma persona y luego misma empresa) y permite seleccionar 2 o más tickets en el tablero para fusionarlos en una transacción atómica sin perder historial.
* **Aprendizaje continuo ("No es un ticket"):** marca falsos positivos con 1 clic para guardarlos en el repositorio **Filtro IA**; bloquea mensajes similares localmente sin gastar IA y alimenta a Gemini como referencia negativa.
* **Indicador de baja certeza:** alerta visual y filtro rápido cuando la clasificación o prioridad quedó debajo de tu umbral configurado (por ejemplo `< 70%`), con botón para confirmar en 1 clic.
* **Control de `thinking_level`:** soporta los 4 niveles oficiales de `gemini-4-hydrogen` (`low`, `medium`, `high`, `xhigh`) y benchmark por ticket (`POST /api/tickets/:id/benchmark-thinking`).
* **Cero infraestructura externa:** base de datos SQLite nativa de Node 22 (`node:sqlite`) guardada en un solo archivo local (`data/auto-tickets.db`).

---

## Requisitos

* **Node.js ≥ 22** (incluye `node:sqlite` integrado)
* Una API Key gratuita de [Google AI Studio](https://aistudio.google.com/apikey)

---

## Instalación y uso

1. Clona el repositorio e instala dependencias:
   ```bash
   git clone https://github.com/MaddozS/auto-tickets.git
   cd auto-tickets
   npm install
   ```

2. *(Opcional)* Crea tu archivo `.env` a partir de `.env.example` (también puedes configurar todo desde la interfaz web):
   ```bash
   cp .env.example .env
   ```

3. Compila y arranca la aplicación:
   ```bash
   npm run build
   npm start
   ```
   Abre **http://127.0.0.1:3001** en tu navegador.
   *(Para desarrollo con recarga en vivo: `npm run dev` y abre **http://localhost:5173**).*

4. Configura en 2 minutos desde el navegador:
   * **Configuración:** pega tu `GEMINI_API_KEY`, elige tus modelos (`gemini-decision-1` para Pasos 1 y 3, `gemini-4-hydrogen` con `thinking_level: medium` o `low` para Paso 2) y prueba el **Simulador de WhatsApp**.
   * **WhatsApp (QR):** pulsa **Conectar WhatsApp** y escanea el QR desde tu teléfono (*Ajustes → Dispositivos vinculados → Vincular un dispositivo*). También puedes usar la vinculación por código de 8 dígitos.
   * **Empresas y Chats:** da de alta tus clientes y vincula sus grupos o contactos.

---

## Variables de entorno (`.env.example`)

| Variable | Default | Descripción |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | *(vacío)* | API Key de Google AI Studio (también editable desde el UI). |
| `GEMINI_MODEL` | `gemini-decision-1` | Modelo para Paso 1 (ruteo/ruido) y Paso 3 (tipo/prioridad). |
| `GEMINI_THINKING_LEVEL` | `low` | Nivel de pensamiento si usas un modelo generativo en Pasos 1/3. |
| `ENABLE_AI_SUMMARY` | `true` | Activa el Paso 2 de consolidación de título y descripción. |
| `SUMMARY_MODEL` | `gemini-4-hydrogen` | Modelo generativo para el Paso 2 (Interactions API). |
| `SUMMARY_THINKING_LEVEL` | `low` | Nivel de pensamiento para el Paso 2 (`low`, `medium`, `high`, `xhigh`). |
| `LOW_CONFIDENCE_THRESHOLD` | `70` | Porcentaje mínimo antes de mostrar alerta de baja certeza (`50`–`95`). |
| `DEBOUNCE_SECONDS` | `20` | Segundos de espera tras el último mensaje para agrupar mensajes seguidos. |
| `LISTEN_GROUPS` | `true` | Habilita o deshabilita la escucha en grupos de WhatsApp. |
| `PORT` | `3001` | Puerto local del servidor. |
| `DATA_DIR` | `./data` | Carpeta local para SQLite, sesión de WhatsApp y archivos multimedia. |

---

## Privacidad y seguridad

* Toda la base de datos (`data/auto-tickets.db`), la sesión de WhatsApp (`data/wa-auth/`) y los archivos multimedia descargados (`data/media/`) viven **localmente** y están excluidos en `.gitignore`.
* El servidor escucha únicamente en `127.0.0.1` por defecto.
* **Nota sobre Free Tier de Google AI Studio:** en la capa gratuita de la API de Gemini, Google puede usar los prompts enviados para mejorar sus modelos. Si manejas datos estrictamente confidenciales, considera usar un proyecto con facturación activa (Paid Tier) en Google AI Studio.
* **Nota sobre WhatsApp Web no oficial:** `@whiskeysockets/baileys` usa el protocolo multidispositivo de WhatsApp Web. Este proyecto opera estrictamente en modo solo lectura para minimizar cualquier riesgo sobre la cuenta.

---

## Licencia

Distribuido bajo licencia **MIT**. Consulta el archivo [LICENSE](./LICENSE) para más detalles.
