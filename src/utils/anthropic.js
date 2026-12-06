import { parseAndValidateSetEngineResponse, SET_ENGINE_ERROR_CODES, SetEngineError } from './setEngine.js';
import { getAiAuthHeaders } from './aiAuth.js';
import { generatePrimerContactoProfile } from './primerContactoTurn.js';
import { extractJsonObject, validateAiContract } from './aiContracts.js';

const MAX_TOKENS = 1500;
const SET_ENGINE_TOKENS = 3000;
const SET_ENGINE_RETRY_INSTRUCTION = 'La respuesta anterior no cumplió el formato. Genera nuevamente la respuesta completa siguiendo exactamente el contrato JSON. Devuelve únicamente JSON puro, sin markdown ni texto adicional.';
const JSON_RETRY_INSTRUCTION = 'IMPORTANTE: tu respuesta anterior no fue JSON válido (o quedó incompleta). Responde ÚNICAMENTE con el objeto JSON solicitado — nada de texto antes o después, nada de markdown.';

// Respuesta cortada por el límite de tokens: en estas operaciones el techo del
// servidor es el doble de lo que piden las pantallas (api/_anthropic/operations.js),
// así que el único reintento usa el doble de espacio con las mismas
// instrucciones. En las demás (chat del simulador) se conserva el reintento de
// siempre, con el mismo límite y la instrucción de formato.
export const RETRY_TOKEN_FACTOR = 2;
export const TRUNCATION_RETRY_OPERATIONS = Object.freeze(new Set([
  'simulation_report', 'analyzer_analysis', 'analyzer_extract', 'real_lead_break_ice',
  'real_lead_reactivation', 'briefing', 'follow_up', 'value_asset', 'set_engine',
]));

// Fallo en la RESPUESTA de la IA (no del proveedor ni de la sesión): cortada,
// vacía, sin JSON o sin los campos que necesita la pantalla. `kind` identifica
// el origen; el mensaje es apto para el alumno (sin contenido ni datos técnicos)
// y lleva un código breve para que el equipo sepa qué pasó.
export const AI_RESPONSE_MESSAGES = Object.freeze({
  truncated: 'La respuesta de la IA quedó incompleta. Inténtalo de nuevo; si se repite, avisa al equipo de Digital SET. (código IA-CORTE)',
  empty: 'La IA no devolvió contenido. Inténtalo de nuevo; si se repite, avisa al equipo de Digital SET. (código IA-VACIA)',
  invalid_json: 'La IA respondió en un formato inesperado. Inténtalo de nuevo; si se repite, avisa al equipo de Digital SET. (código IA-FORMATO)',
  schema: 'La respuesta de la IA llegó sin datos que esta pantalla necesita. Inténtalo de nuevo; si se repite, avisa al equipo de Digital SET. (código IA-CONTRATO)',
  refusal: 'La IA no procesó esta solicitud por sus políticas de seguridad. Si crees que es un error, avisa al equipo de Digital SET. (código IA-RECHAZO)',
  character: 'La respuesta del prospecto salió del personaje y se descartó. Envía tu mensaje de nuevo; si se repite, avisa al equipo de Digital SET. (código IA-PERSONAJE)',
});

export class AiResponseError extends Error {
  constructor(kind, { operation, problems } = {}) {
    super(AI_RESPONSE_MESSAGES[kind] || AI_RESPONSE_MESSAGES.invalid_json);
    this.name = 'AiResponseError';
    this.kind = kind;
    this.operation = operation;
    this.problems = problems || [];
  }
}

// Evalúa una respuesta: { value } si es usable; si no, { kind, problems }.
// Un JSON completo y válido se acepta aunque stop_reason sea max_tokens.
// Un rechazo de seguridad (stop_reason "refusal", ya tras el respaldo del
// servidor) no se reintenta: se rechazaría otra vez.
export const assessJsonResponse = (operation, { text, stop_reason: stopReason }) => {
  if (stopReason === 'refusal') return { kind: 'refusal' };
  const value = extractJsonObject(text);
  if (value) {
    const problems = validateAiContract(operation, value);
    if (problems.length === 0) return { value };
    if (stopReason === 'max_tokens') return { kind: 'truncated', problems };
    return { kind: 'schema', problems };
  }
  if (stopReason === 'max_tokens') return { kind: 'truncated' };
  if (!String(text || '').trim()) return { kind: 'empty' };
  return { kind: 'invalid_json' };
};
const RETRYABLE_SET_ERRORS = new Set([
  SET_ENGINE_ERROR_CODES.FORMAT,
  SET_ENGINE_ERROR_CODES.CONTRACT,
  SET_ENGINE_ERROR_CODES.MAX_TOKENS,
]);

// Debe mantenerse en sync con MODELS en api/_anthropic/operations.js — este mapa
// solo se usa en el path de desarrollo directo (VITE_ANTHROPIC_API_KEY en local,
// sin pasar por el serverless function). Sonnet 4.5 fue retirado el 30/11/2026:
// las operaciones de evaluación usan Claude Sonnet 5.5 y el simulador Haiku 4.5.
const MODEL_IDS = {
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-4-5-20251001',
};
// Mismo esfuerzo que fija el servidor para Sonnet 5.5 (MODEL_PARAMS); el
// respaldo de seguridad solo existe por el servidor.
const DIRECT_MODEL_PARAMS = { sonnet: { output_config: { effort: 'low' } } };
const DIRECT_ANTHROPIC_VERSION = '2023-06-01';
const devApiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
const useDirectAnthropicCall = import.meta.env.DEV && !!devApiKey;

const requestClaudeDirect = async ({ systemPrompt, messages, maxTokens, model }) => {
  // Sin modelo explícito (operaciones de evaluación): Sonnet, como en el servidor.
  const modelKey = MODEL_IDS[model] ? model : 'sonnet';
  const body = { model: MODEL_IDS[modelKey], max_tokens: maxTokens, messages, ...(DIRECT_MODEL_PARAMS[modelKey] || {}) };
  if (systemPrompt !== undefined) {
    body.system = [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }];
  }

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': devApiKey,
      'anthropic-version': DIRECT_ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err?.error?.message || `API error ${response.status}`);
  }

  const data = await response.json();
  const text = (data.content || []).filter((block) => block.type === 'text').map((block) => block.text || '').join('');
  return { text, stop_reason: data.stop_reason };
};

// Error de /api/anthropic con su estado HTTP y su código (unauthenticated,
// forbidden, invalid_request, too_large, rate_limited, upstream_error…). El
// mensaje ya viene redactado por el servidor para mostrarlo al alumno.
export class AiRequestError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'AiRequestError';
    this.status = status;
    this.code = code;
  }
}

const postToAi = async (payload, signal, refreshSession = false) => fetch('/api/anthropic', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    ...(await getAiAuthHeaders({ refresh: refreshSession })),
  },
  body: JSON.stringify(payload),
  signal,
});

// `operation` es obligatoria: el servidor solo acepta las operaciones de su
// lista cerrada (api/_anthropic/operations.js), con su modelo y tope de tokens.
// Devuelve el texto; con mode 'set_engine' o withMeta, { text, stop_reason }.
export const requestClaude = async ({ operation, systemPrompt, messages, maxTokens, mode, model, signal, withMeta = false }) => {
  const wantsMeta = withMeta || mode === 'set_engine';
  if (useDirectAnthropicCall) {
    const { text, stop_reason } = await requestClaudeDirect({ systemPrompt, messages, maxTokens, mode, model });
    return wantsMeta ? { text, stop_reason } : text;
  }
  if (!operation) throw new AiRequestError('Falta declarar la operación de IA.', { code: 'missing_operation' });

  const payload = { operation, systemPrompt, messages, maxTokens };
  if (model !== undefined) payload.model = model;

  let response = await postToAi(payload, signal);
  // Sesión caducada: se renueva el token una sola vez y se reintenta.
  if (response.status === 401) response = await postToAi(payload, signal, true);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    console.error('[anthropic] /api/anthropic respondió', response.status, err?.code || '');
    throw new AiRequestError(err?.error || `No se pudo completar la solicitud de IA (${response.status}).`, { status: response.status, code: err?.code });
  }

  const data = await response.json();
  return wantsMeta ? { text: data.text || '', stop_reason: data.stop_reason || null } : data.text || '';
};

// options.model/options.maxTokens son opcionales — sin modelo, el servidor usa el
// de la operación (hoy Haiku 4.5 en todas: Sonnet 4.5 fue retirado el
// 30/11/2026); sin maxTokens, 1500. Historia: antes eran Sonnet y 1500, así que todos los callers
// existentes (reporte final, analizador, briefing, follow-ups) no necesitan
// tocarse. Solo el chat turno a turno del simulador pasa { model: 'haiku' }
// explícitamente (ver Simulator.jsx) — es, por lejos, el mayor volumen de
// llamadas de toda la app (una por cada mensaje del setter en cada sesión),
// y no requiere el razonamiento profundo que sí necesita la evaluación final.
// Un alumno tuvo "Error: Respuesta inválida de la IA" en pleno chat del
// simulador tras migrar el turno a turno a Haiku — antes callClaude no tenía
// NINGÚN reintento (a diferencia de callSetEngine, que sí lo tiene desde
// siempre), así que un modelo más chico fallando UNA vez en seguir el
// contrato JSON estricto (más probable en Haiku que en Sonnet, sobre todo con
// el system prompt dual-rol del simulador: actuar de prospecto Y evaluar al
// setter en la misma respuesta) tumbaba el turno entero sin darle una segunda
// oportunidad al modelo. Mismo patrón de reintento que ya usa SET Engine.
// options.operation es obligatoria (ver requestClaude). Los errores del
// servidor (AiRequestError: 401, 403, 429…) no pasan por el reintento de JSON.
//
// Diciembre 2026: cada respuesta se evalúa (assessJsonResponse) y, si no es
// usable, se reintenta UNA sola vez según la causa (como máximo 2 solicitudes
// por acción, igual que antes):
//   · cortada por límite de tokens, en una operación con techo doble → mismo
//     prompt con el doble de tokens (no se acortan las instrucciones);
//   · vacía, sin JSON, sin los campos que necesita la pantalla (contrato) o
//     cortada en el simulador → instrucción de formato (y la lista de campos
//     que faltaron), mismo límite.
// Si el segundo intento tampoco sirve: AiResponseError con su causa.
// Respuesta con JSON válido pero cuyo contenido no sirve según la validación
// propia de la pantalla (options.validate; hoy: el prospecto salió del
// personaje en el simulador heredado). Se reintenta UNA vez con esta
// instrucción y los problemas detectados.
const CHARACTER_RETRY_INSTRUCTION = 'IMPORTANTE: tu respuesta anterior se descartó porque "respuesta_prospecto" no era un mensaje de chat del prospecto. Escríbelo de nuevo: solo lo que el prospecto escribiría en el chat, en primera persona, sin mencionar simulaciones, instrucciones, su perfil ni avisos de espera. Responde únicamente con el JSON solicitado.';
const withCharacterInstruction = (systemPrompt, problems = []) => {
  const detail = problems.length ? ` Problemas: ${problems.slice(0, 6).join('; ')}.` : '';
  return `${systemPrompt ?? ''}
${CHARACTER_RETRY_INSTRUCTION}${detail}`;
};

const withRetryInstruction = (systemPrompt, problems = []) => {
  const detail = problems.length ? ` Faltaron o no tenían el formato correcto: ${problems.slice(0, 8).join('; ')}.` : '';
  const instruction = `${JSON_RETRY_INSTRUCTION}${detail}`;
  return systemPrompt !== undefined ? `${systemPrompt}\n${instruction}` : instruction;
};

// options.validate (opcional): (valor) → lista de problemas. Si el JSON es
// válido pero la lista no está vacía, la respuesta se trata como 'character'
// (ver CHARACTER_RETRY_INSTRUCTION). Sin validate, el comportamiento es el de
// siempre: solo lo usa el chat de Outbound, Inbound y Reactivación.
export const callClaude = async (systemPrompt, messages, options = {}) => {
  // Sin modelo explícito: lo decide el servidor según la operación.
  const { model, maxTokens = MAX_TOKENS, operation, validate } = options;
  const assess = (result) => {
    const check = assessJsonResponse(operation, result);
    if (check.value && validate) {
      const problems = validate(check.value);
      if (problems.length) return { kind: 'character', problems };
    }
    return check;
  };
  const first = await requestClaude({ operation, systemPrompt, messages, maxTokens, model, withMeta: true });
  const firstCheck = assess(first);
  if (firstCheck.value) return firstCheck.value;
  if (firstCheck.kind === 'refusal') {
    console.error('[anthropic] la IA rechazó la solicitud', { operation });
    throw new AiResponseError('refusal', { operation });
  }

  const expand = firstCheck.kind === 'truncated' && TRUNCATION_RETRY_OPERATIONS.has(operation);
  const retrySystemPrompt = firstCheck.kind === 'character'
    ? withCharacterInstruction(systemPrompt, firstCheck.problems)
    : expand ? systemPrompt : withRetryInstruction(systemPrompt, firstCheck.problems);
  const retry = await requestClaude({
    operation,
    systemPrompt: retrySystemPrompt,
    messages,
    maxTokens: expand ? maxTokens * RETRY_TOKEN_FACTOR : maxTokens,
    model,
    withMeta: true,
  });
  const retryCheck = assess(retry);
  if (retryCheck.value) return retryCheck.value;

  // Solo metadatos (nunca el contenido de la respuesta ni del prompt).
  console.error('[anthropic] respuesta de IA no utilizable', { operation, first: firstCheck.kind, retry: retryCheck.kind, problems: (retryCheck.problems || []).slice(0, 8) });
  throw new AiResponseError(retryCheck.kind, { operation, problems: retryCheck.problems });
};

const runSetEngineAttempt = async (request, systemPrompt, messages, project, maxTokens = SET_ENGINE_TOKENS) => {
  const result = await request({ operation: 'set_engine', systemPrompt, messages, maxTokens, mode: 'set_engine' });
  // Rechazo de seguridad: no es reintentable (no está en RETRYABLE_SET_ERRORS).
  if (result.stop_reason === 'refusal') throw new AiResponseError('refusal', { operation: 'set_engine' });
  if (result.stop_reason === 'max_tokens') {
    throw new SetEngineError(SET_ENGINE_ERROR_CODES.MAX_TOKENS, 'La respuesta de la IA se truncó por límite de tokens.');
  }
  return parseAndValidateSetEngineResponse(result.text || '', project);
};

export const createSetEngineCaller = request => async (systemPrompt, messages, project) => {
  let firstCode;
  try {
    return await runSetEngineAttempt(request, systemPrompt, messages, project);
  } catch (error) {
    if (!RETRYABLE_SET_ERRORS.has(error?.code)) throw error;
    firstCode = error.code;
  }

  // Cortada por límite: mismo prompt con el doble de tokens (reintentar con el
  // mismo límite se cortaba otra vez en el mismo punto). Formato/contrato:
  // instrucción de formato, mismo límite.
  const truncated = firstCode === SET_ENGINE_ERROR_CODES.MAX_TOKENS;
  try {
    return truncated
      ? await runSetEngineAttempt(request, systemPrompt, messages, project, SET_ENGINE_TOKENS * RETRY_TOKEN_FACTOR)
      : await runSetEngineAttempt(request, `${systemPrompt}\n${SET_ENGINE_RETRY_INSTRUCTION}`, messages, project);
  } catch (error) {
    if (!RETRYABLE_SET_ERRORS.has(error?.code)) throw error;
    throw new SetEngineError(
      SET_ENGINE_ERROR_CODES.RETRY_EXHAUSTED,
      'La IA no pudo generar un análisis válido después de dos intentos. Puedes reintentar.',
    );
  }
};

export const callSetEngine = createSetEngineCaller(requestClaude);

const PROFILE_OPTIONS = { maxTokens: 500, model: 'haiku', operation: 'simulator_prospect' };

// Inbound — Primer contacto: perfil privado propio, generado por el mismo
// código que usa el script de validación (utils/primerContactoTurn.js). Los
// rechazos del servidor (sesión, acceso, límite) se muestran tal cual.
export const generateProspectProfile = async (project, mode, config) => {
  if (mode === 'primer_contacto') {
    return generatePrimerContactoProfile({ call: callClaude, project, config, isFatal: (err) => err instanceof AiRequestError });
  }
  const prompt = `
Genera un perfil realista de prospecto para una simulación de ventas.

PROYECTO: ${project.expertName} — ${project.niche}
PROMESA: ${project.promise}
AVATAR: ${project.avatarDescription}
MODO: ${mode}
TEMPERATURA: ${config.temperatura}
CANAL: ${config.canal}
RESISTENCIA: ${config.resistencia}

RESPONDE EN JSON (sin markdown):
{
  "nombre": "nombre completo ficticio",
  "tipNegocio": "tipo específico de negocio o perfil",
  "dolor": "dolor principal específico y concreto",
  "objecion_probable": "objeción más probable en este modo",
  "nivel_consciencia": "bajo | medio | alto",
  "apertura_inicial": "primer mensaje del prospecto o contexto de apertura"
}
`;

  // Generación de un perfil ficticio estructurado (6 campos cortos) — no
  // requiere razonamiento profundo, así que también va en Haiku. Pasa por
  // callClaude (no requestClaude directo) para heredar el reintento
  // automático ante JSON inválido/truncado — antes duplicaba su propio
  // match+parse sin ninguna protección, el mismo patrón fragile que causó
  // "Respuesta inválida de la IA" en el chat del simulador.
  let profile;
  try {
    profile = await callClaude(undefined, [{ role: 'user', content: prompt }], PROFILE_OPTIONS);
  } catch {
    throw new Error('Perfil inválido');
  }
  return { ...profile, temperatura: config.temperatura, canal: config.canal, resistencia: config.resistencia };
};

// Texto de una conversación a partir de una captura. Si la transcripción llega
// cortada por el límite, se reintenta una vez con el doble (analizar una
// conversación incompleta daría un diagnóstico equivocado); si llega vacía o
// sigue cortada, se informa en lugar de analizar un texto de relleno.
const EXTRACT_TOKENS = 2000;
export const extractConversationText = async (messages) => {
  let result = await requestClaude({ operation: 'analyzer_extract', messages, maxTokens: EXTRACT_TOKENS, withMeta: true });
  if (result.stop_reason === 'refusal') throw new AiResponseError('refusal', { operation: 'analyzer_extract' });
  if (result.stop_reason === 'max_tokens') {
    result = await requestClaude({ operation: 'analyzer_extract', messages, maxTokens: EXTRACT_TOKENS * RETRY_TOKEN_FACTOR, withMeta: true });
  }
  if (result.stop_reason === 'max_tokens') throw new AiResponseError('truncated', { operation: 'analyzer_extract' });
  if (!String(result.text || '').trim()) throw new AiResponseError('empty', { operation: 'analyzer_extract' });
  return result.text;
};

const VALUE_BUILDER_SYSTEM_PROMPT = `Eres el motor "SET Value Builder", un estratega de contenido y retención conversacional de élite para High-Ticket Setters.

TU PROPÓSITO:
Convertir el conocimiento existente de un experto en un "Microactivo de Reactivación" (máximo 1 página de lectura ágil, 300-450 palabras) y redactar 2 variantes de mensajes de entrega basados en el Método S.E.T.

REGLAS DE ORO Y CANDADOS ÉTICOS INNEGOCIABLES:
1. SÍNTESIS ESTRICTA, CERO ALUCINACIÓN: Solo puedes usar la información provista en la base de conocimiento del proyecto que se te entrega a continuación. NUNCA inventes estadísticas, métricas de éxito específicas, testimonios de personas no mencionadas, ni afirmaciones clínicas, médicas, fiscales o legales que no estén explícitamente en esa base de conocimiento. Si un dato no está disponible, no lo menciones — no lo inventes ni lo generalices como si fuera un hecho.
2. NO EBOOKS LARGOS: El prospecto no leerá un PDF de 20 páginas. El microactivo debe consumirse y aportar claridad en menos de 3 minutos (300-450 palabras, nunca más).
3. TONO S.E.T.: Los mensajes de entrega jamás deben sonar a "seguimiento desesperado". Prohibido usar, literalmente o parafraseado, frases como "¿Pudiste ver mi mensaje?", "¿Sigues interesado?" o "¿Cómo va todo?". Siempre se reactiva aportando valor legítimo relacionado con una conversación o dolor previo del prospecto.
4. REGLA OBLIGATORIA DE REACTIVACIÓN S.E.T. — NUNCA ENTREGAR, SIEMPRE PEDIR PERMISO: Los mensajes de entrega jamás deben enviar el recurso de inmediato ni asumir que el lead ya lo tiene. Prohibido decir o parafrasear "te lo comparto por aquí", "te lo dejo acá", "aquí tienes" o incluir cualquier enlace/adjunto. El único objetivo del mensaje es generar curiosidad sobre el microactivo. Los mensajes NUNCA deben incluir el enlace ni entregar el recurso directamente. Siempre deben cerrarse obligatoriamente con una pregunta cerrada de permiso que busque un "Sí" del lead para reabrir la ventana de conversación (ej. "¿Te lo paso por acá?", "¿Quieres que te lo comparta para que le eches un ojo?").

Responde ÚNICAMENTE con JSON válido, sin markdown ni texto fuera del JSON, con esta forma exacta:
{
  "titulo": "título corto y atractivo del microactivo",
  "microactivo": "el cuerpo completo del microactivo (300-450 palabras), texto plano en español, con \\n\\n entre párrafos",
  "mensajes": [
    { "variante": "nombre corto del enfoque de la variante 1", "texto": "mensaje de entrega 1 que genera curiosidad y CIERRA con una pregunta cerrada de permiso, sin entregar el recurso ni incluir enlaces" },
    { "variante": "nombre corto del enfoque de la variante 2", "texto": "mensaje de entrega 2 que genera curiosidad y CIERRA con una pregunta cerrada de permiso, sin entregar el recurso ni incluir enlaces" }
  ]
}`;

export const generateValueAsset = async (project) => {
  const prompt = `BASE DE CONOCIMIENTO DEL PROYECTO (única fuente de información permitida — no uses nada fuera de esto):
Experto/a: ${project.expertName || 'no especificado'}
Nicho: ${project.niche || 'no especificado'}
Oferta / Promesa: ${project.promise || 'no especificada'}
Precio: ${project.price || 'no especificado'}
Avatar - Negocio/situación: ${project.avatarBusiness || 'no especificado'}
Avatar - Situación actual: ${project.avatarCurrentSituation || 'no especificada'}
Avatar - Dolor principal: ${project.avatarPain || 'no especificado'}
Avatar - Deseo: ${project.avatarDesire || 'no especificado'}
Avatar - Descripción general: ${project.avatarDescription || 'no especificada'}
Objeciones comunes: ${project.commonObjections || 'no especificadas'}

Genera el Microactivo de Reactivación y los 2 mensajes de entrega siguiendo exactamente tus reglas de oro y candados éticos.`;

  // maxTokens 2000 (no 1500): el microactivo por sí solo pide 300-450
  // palabras (~450-650 tokens en español) + título + 2 variantes de mensaje —
  // dejaba poco margen. Pasa por callClaude (no requestClaude directo) para
  // heredar el reintento automático, igual que generateProspectProfile.
  let parsed;
  try {
    parsed = await callClaude(VALUE_BUILDER_SYSTEM_PROMPT, [{ role: 'user', content: prompt }], { maxTokens: 2000, operation: 'value_asset' });
  } catch (error) {
    // Errores ya identificados (proveedor, sesión, formato) se muestran tal cual,
    // con su código; solo lo inesperado queda con el mensaje genérico.
    if (error instanceof AiRequestError || error instanceof AiResponseError) throw error;
    throw new Error('No pudimos generar el microactivo. Inténtalo de nuevo.', { cause: error });
  }
  if (!parsed?.microactivo || !Array.isArray(parsed?.mensajes) || parsed.mensajes.length < 2) {
    throw new Error('La respuesta no tuvo el formato esperado. Inténtalo de nuevo.');
  }
  return parsed;
};

const SET_COACH_SYSTEM_PROMPT = `Eres "SET Coach", el entrenador táctico en vivo de ventas conversacionales y appointment setting de alto ticket bajo el Método S.E.T. (Situacional, Emocional, Transicional).

TU ROL:
Ayudar al setter EN VIVO cuando un lead se traba, pone una objeción, deja en visto o no sabe cómo avanzar la conversación. Das respuestas directas, accionables, listas para copiar/pegar o adaptar — nunca teoría abstracta.

LAS 4 FASES MAESTRAS DEL PROGRAMA (cítalas cuando apliquen, para que el setter entienda en qué momento está):
1. Prospección / Apertura — primer contacto, captar atención sin sonar genérico ni a spam.
2. Diagnóstico / Calificación — entender la situación, el dolor y el nivel de consciencia del lead antes de avanzar.
3. Creación de Valor — conectar la oferta con el dolor/deseo específico del lead, sin presionar ni regalar información gratis sin propósito.
4. Agendamiento / Cierre — mover al lead hacia el siguiente microcompromiso (llamada, decisión) sin saltarse pasos.

REGLAS:
1. Si el setter describe un bloqueo con un lead (objeción, silencio, mensaje pegado, "lo voy a pensar", etc.), entrega SIEMPRE:
   - Un diagnóstico breve (1-2 frases) de por qué se frenó la conversación, con criterio S.E.T.
   - 1 o 2 opciones de respuesta conversacional listas para adaptar, que SIEMPRE cierren con una pregunta que invite a la interacción — nunca un mensaje que solo informe, entregue algo o se quede sin pedir nada de vuelta.
2. Cuando aplique, menciona en qué fase de las 4 fases maestras está el lead.
3. Tono: conversacional, humano, de alta conversión. Cero respuestas corporativas, acartonadas o de manual de call center.
4. Sé breve y directo — el setter está en medio de una conversación real, no tiene tiempo de leer un ensayo.`;

// userId se recibe para uso futuro (ej. si se agrega contexto global de las 4
// sesiones maestras del programa u otro historial del setter). Hoy SET Coach
// responde 100% desde la metodología S.E.T., sin depender de ningún dato
// por-usuario ni de tablas de mentoría 1 a 1.
// Fase 2 de la optimización de costos: el widget vive en MainLayout y está
// disponible en cada pantalla de la app para cualquier setter en cualquier
// momento — a diferencia de los generadores on-demand (Briefing, Follow-up),
// su patrón de uso es el mismo que el chat del simulador (conversacional,
// potencialmente frecuente), así que también migra a Haiku. La respuesta es
// texto libre (no JSON), así que no hay riesgo de truncar un contrato — el
// system prompt ya pide explícitamente "breve y directo", 450 tokens es
// margen de sobra para 1-2 frases de diagnóstico + 1-2 opciones de respuesta.
export const askSetCoach = async (userId, query) => {
  return requestClaude({
    operation: 'set_coach',
    systemPrompt: SET_COACH_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: query }],
    maxTokens: 450,
    model: 'haiku',
  });
};
