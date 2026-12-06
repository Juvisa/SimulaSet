// Modalidades Outbound, Inbound — Call Confirmer y Reactivación (una sola
// llamada de doble rol: prospecto + coaching). Primer contacto NO usa nada de
// este módulo: tiene su propio flujo (primerContactoTurn.js).
//
// Problema que resuelve: la apertura se pedía con el texto técnico
// "START_SIMULATION", sin explicar qué debía escribir el prospecto en su primer
// mensaje. El modelo lo interpretaba como una orden fuera de la ficción y a
// veces respondía fuera del personaje («¡Listo! Estoy en simulación como…»,
// «ESPERANDO PRIMER MENSAJE DEL SETTER»), revelando además datos internos del
// perfil. Además, ninguna respuesta se revisaba: cualquier JSON se mostraba.
//
// Ahora:
//   1. la apertura es una consigna explícita por modalidad (buildLegacyOpeningRequest);
//   2. la conversación enviada en cada turno empieza con esa misma consigna, así
//      el modelo siempre ve una conversación coherente (buildLegacyHistory);
//   3. cada respuesta se revisa (findCharacterProblems): si el mensaje del
//      prospecto está vacío o sale del personaje, callClaude reintenta UNA vez
//      con una instrucción de corrección y, si vuelve a fallar, lo descarta;
//   4. si la apertura no se logra, se usa una apertura de respaldo neutra
//      (LEGACY_FALLBACK_OPENINGS), para que la sesión pueda empezar.

export const LEGACY_MODES = Object.freeze(['outbound', 'inbound', 'reactivacion']);
export const isLegacyMode = (mode) => LEGACY_MODES.includes(mode);

const nameOf = (profile) => String(profile?.nombre || '').trim() || 'el prospecto';
const channelOf = (profile) => String(profile?.canal || '').trim() || 'WhatsApp';
const expertOf = (project) => String(project?.expertName || '').trim() || 'el experto';

const REACTIVATION_SITUATIONS = Object.freeze({
  no_show: (p, e) => `Tenías una llamada agendada con el equipo de ${e} y no te conectaste, sin avisar. Ahora te vuelven a escribir por ${channelOf(p)}.`,
  cancelo: (p, e) => `Tenías una llamada agendada con el equipo de ${e} y la cancelaste avisando antes. Ahora te vuelven a escribir por ${channelOf(p)}.`,
  lead_frio: (p, e) => `Hace un tiempo hablaste con el equipo de ${e} y dejaste de responder. Ahora te vuelven a escribir por ${channelOf(p)}.`,
});

const OPENING_SITUATIONS = Object.freeze({
  outbound: (p) => `Una persona que no conoces te acaba de escribir por ${channelOf(p)}. Escribe tu primera respuesta: breve y natural, como alguien que todavía no sabe quién le escribe ni para qué.`,
  inbound: (p, project) => `Agendaste una llamada con el equipo de ${expertOf(project)} después de ver un anuncio, y te escriben por ${channelOf(p)}. Escribe tu primer mensaje en el chat: breve y sin entusiasmo todavía (por ejemplo, confirmar que viste el mensaje o preguntar de qué se trata la llamada).`,
  reactivacion: (p, project) => `${(REACTIVATION_SITUATIONS[p?.situacionReactivacion] || REACTIVATION_SITUATIONS.no_show)(p, expertOf(project))} Escribe tu primera respuesta: breve, algo incómoda o evasiva, sin explicar todavía qué pasó.`,
});

// Consigna de apertura (primer mensaje de la conversación enviada al modelo).
// Es una instrucción del sistema, no un mensaje del setter, y lo dice.
export const buildLegacyOpeningRequest = (mode, project, profile) => {
  const situation = (OPENING_SITUATIONS[mode] || OPENING_SITUATIONS.outbound)(profile, project);
  return [
    '[Inicio de la conversación. Esta es una consigna del sistema, no un mensaje del setter.]',
    `${situation}`,
    `En "respuesta_prospecto" escribe SOLO ese primer mensaje de chat de ${nameOf(profile)}, en primera persona. Todavía no hay mensaje del setter que evaluar: en "coaching" usa puntuacion_mensaje 0 y textos vacíos.`,
  ].join('\n');
};

// Conversación enviada al modelo en cada turno: la consigna de apertura, luego
// los mensajes visibles (prospecto → assistant, setter → user) y el mensaje
// nuevo del setter. Siempre empieza y termina con un turno del usuario.
export const buildLegacyHistory = ({ mode, project, profile, messages, newSetterMessage }) => {
  const history = [{ role: 'user', content: buildLegacyOpeningRequest(mode, project, profile) }];
  for (const m of messages || []) {
    if (m.role === 'prospect' && m.content) history.push({ role: 'assistant', content: m.content });
    else if (m.role === 'setter' && m.content) history.push({ role: 'user', content: m.content });
  }
  history.push({ role: 'user', content: newSetterMessage });
  return history;
};

// Señales de que el texto no es un mensaje de chat del prospecto. Cada patrón
// apunta a lenguaje que una persona real no escribiría en ese chat (se probó
// contra conversaciones reales para evitar falsos positivos: «se me complicó»,
// «¿quién habla?», «simulación de sonrisa», mayúsculas de enojo…).
const CHARACTER_PATTERNS = Object.freeze([
  [/START_SIMULATION|inicio de la conversaci[oó]n|consigna del sistema/i, 'menciona la consigna técnica de inicio'],
  [/\b(estoy|estamos|seguimos|empieza|comienza|inicia|modo)\s+(en\s+)?(la\s+|una\s+)?simulaci[oó]n\b|\bes una simulaci[oó]n\b|\bsimulaci[oó]n (de venta|de prospect|de rol|como)|\bsimulando (ser|que soy)/i, 'menciona la simulación'],
  [/\b(soy|como|eres)\s+(una?\s+)?(ia|i\.a\.|inteligencia artificial|modelo de lenguaje|asistente virtual|chatbot|bot)\b/i, 'se presenta como IA'],
  [/\b(mi personaje|interpreto (a|al|el papel)|interpretando (a|al|el papel)|en el (papel|rol) de|haciendo de (prospecto|lead|cliente))\b/i, 'habla de su personaje'],
  [/\bsoy (un|una|el|la) (lead|prospecto)\b|\b(lead|prospecto) en modo\b/i, 'se describe como lead o prospecto'],
  [/\bresistencia (alta|media|baja)\b|\btemperatura (fr[ií]a|fr[ií]o|tibia|tibio|caliente)\b|\bnivel de consciencia\b/i, 'revela datos internos del perfil'],
  [/\bmodo\s+(outbound|inbound|reactivaci[oó]n|no[_ -]?show)\b/i, 'revela la modalidad'],
  [/\b[a-z]+_[a-z]+(?:_[a-z]+)*\b/i, 'contiene un identificador técnico'],
  [/\b(coaching|puntuaci[oó]n del mensaje|estado del lead|etapa set)\b/i, 'mezcla la evaluación con el mensaje'],
  [/esperando (tu|el|su|un)?\s*(primer )?mensaje|espero (tu|el|su) primer mensaje|(primer|tu) mensaje del setter|\bsetter:/i, 'es un aviso de espera, no un mensaje'],
  [/^\s*[[{]/, 'contiene datos estructurados'],
]);

// Problemas del mensaje del prospecto (lista vacía = válido).
export const findCharacterProblems = (text) => {
  const message = typeof text === 'string' ? text.trim() : '';
  if (!message) return ['respuesta_prospecto vacía'];
  return CHARACTER_PATTERNS.filter(([re]) => re.test(message)).map(([, label]) => `respuesta_prospecto ${label}`);
};

// Validación que callClaude aplica a cada respuesta del chat heredado.
export const validateLegacyTurn = (value) => {
  if (!value || typeof value !== 'object') return ['respuesta sin formato'];
  return findCharacterProblems(value.respuesta_prospecto);
};

// Apertura de respaldo (solo si la IA no logra una apertura válida tras el
// reintento): neutra, sin datos del perfil, coherente con cada modalidad.
export const LEGACY_FALLBACK_OPENINGS = Object.freeze({
  outbound: Object.freeze({ respuesta_prospecto: 'Hola, ¿quién habla?', estado_lead: 'abierto' }),
  inbound: Object.freeze({ respuesta_prospecto: 'Hola, sí, vi el mensaje. ¿De qué se trata la llamada?', estado_lead: 'sin_compromiso' }),
  reactivacion: Object.freeze({ respuesta_prospecto: 'Hola… sí, disculpa, se me complicaron las cosas.', estado_lead: 'resistente' }),
});
