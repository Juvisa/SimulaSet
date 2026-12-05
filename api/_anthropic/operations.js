// Lista CERRADA de operaciones de IA que el frontend puede pedir a
// /api/anthropic. Cada una fija sus modelos permitidos y su tope de tokens de
// salida, igual a lo que usa hoy su pantalla (medido en el código): el servidor
// nunca da más de lo que la app necesita. Cualquier otra operación se rechaza.
//
// Fase D (pendiente, requisito de la Acreditación de Práctica v2): mover aquí
// también los prompts de las operaciones evaluadoras, para que el navegador
// envíe datos y no instrucciones.

// Alias de modelo → modelo real. El navegador nunca envía un id de modelo.
// claude-sonnet-4-5 fue RETIRADO por Anthropic el 30/11/2026 (la API responde
// 404). Las operaciones de evaluación y análisis pasan a Claude Sonnet 5.5, su
// reemplazo recomendado; el chat del simulador sigue en Haiku 4.5. Un id
// retirado no debe quedar en este mapa.
export const MODELS = Object.freeze({
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-4-5-20251001',
});

// Parámetros de la solicitud que fija el servidor según el modelo (el navegador
// no puede elegirlos). Sonnet 5.5:
//   · razonamiento adaptativo (por defecto) con esfuerzo bajo: la recomendación
//     de Anthropic para respuestas de una sola llamada; el razonamiento cuenta
//     dentro de max_tokens, por eso existe el reintento por corte;
//   · respaldo del servidor ante un rechazo de seguridad (fallbacks "default").
//     `betas` va en la cabecera (ver handler.js).
export const MODEL_PARAMS = Object.freeze({
  sonnet: Object.freeze({
    output_config: Object.freeze({ effort: 'low' }),
    fallbacks: 'default',
    betas: Object.freeze(['server-side-fallback-2026-07-01']),
  }),
});

// Alias de modelos retirados que aún pueden llegar desde pestañas abiertas con
// el frontend anterior: se atienden con el modelo de la operación en vez de
// rechazarlos. Hoy ninguno ("sonnet" vuelve a ser un alias vigente).
export const RETIRED_MODEL_ALIASES = Object.freeze([]);

const op = (models, maxTokens, extra = {}) => Object.freeze({ models: Object.freeze(models), maxTokens, images: false, ...extra });

// maxTokens es el TECHO del servidor. En las operaciones con contrato JSON (o la
// extracción de texto) el techo es el doble de lo que pide la pantalla: si la
// respuesta llega cortada por el límite (stop_reason = max_tokens), el cliente
// reintenta UNA vez con el doble (ver callClaude / RETRY_TOKEN_FACTOR). La
// primera solicitud usa siempre el valor de la pantalla.
export const AI_OPERATIONS = Object.freeze({
  // Simulador
  simulator_prospect: op(['haiku'], 500),
  simulator_turn: op(['haiku'], 800),
  simulation_report: op(['sonnet'], 4000), // pide 2000
  // Analizador de conversaciones
  analyzer_extract: op(['sonnet'], 4000, { images: true }), // pide 2000
  analyzer_analysis: op(['sonnet'], 9000), // pide 4500 (Sonnet 5.5 escribe análisis más completos)
  // Conversaciones reales (SET Engine)
  set_engine: op(['sonnet'], 6000), // pide 3000
  real_lead_break_ice: op(['sonnet'], 4000), // pide 2000
  real_lead_reactivation: op(['sonnet'], 4000), // pide 2000
  briefing: op(['sonnet'], 5000), // pide 2500
  follow_up: op(['sonnet'], 4000), // pide 2000
  // Otras herramientas
  value_asset: op(['sonnet'], 4000), // pide 2000
  set_coach: op(['haiku'], 450),
  mission_evaluation: op(['sonnet'], 1500),
});

// Límites de tamaño comunes (holgados respecto al uso real, pero acotados).
export const LIMITS = Object.freeze({
  bodyBytes: 4_500_000, // límite de Vercel para el cuerpo de una función
  systemPromptChars: 40_000,
  messages: 120,
  textChars: 200_000, // suma de todo el texto de los mensajes
  imagesPerRequest: 1,
  imageBase64Chars: 4_400_000,
});

export const IMAGE_MEDIA_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
