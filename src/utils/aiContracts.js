// Contratos de respuesta de la IA por operación: los campos que cada pantalla
// NECESITA para mostrarse sin romperse (no todo lo que pide el prompt). Si la
// respuesta no los cumple, callClaude lo trata como formato inválido: reintenta
// una vez y, si persiste, informa el problema al alumno — nunca se muestra un
// resultado incompleto ni se ocultan errores.

// Extrae el primer objeto JSON completo de un texto. Tolera bloques ```json,
// texto antes/después y llaves dentro de cadenas. Devuelve null si no hay un
// objeto parseable (p. ej. JSON cortado).
export const extractJsonObject = (raw) => {
  const text = String(raw || '').trim();
  if (!text) return null;
  const candidates = [text, text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')];
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch { /* se prueba el siguiente método */ }
  }
  // Recorrido de llaves balanceadas respetando cadenas JSON.
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const value = JSON.parse(text.slice(start, i + 1));
            if (value && typeof value === 'object' && !Array.isArray(value)) return value;
          } catch { /* objeto no válido: se prueba el siguiente inicio */ }
          break;
        }
      }
    }
  }
  return null;
};

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string';
const isFilled = (v) => typeof v === 'string' && v.trim() !== '';
const isNumberLike = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));

// Pequeño validador declarativo: cada regla es [ruta, comprobación, descripción].
const check = (value, rules) => {
  const problems = [];
  for (const [path, test, description] of rules) {
    const target = path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), value);
    if (!test(target)) problems.push(`${path}: ${description}`);
  }
  return problems;
};
const arrayOf = (itemTest) => (v) => Array.isArray(v) && v.every(itemTest);
const nonEmptyArrayOf = (itemTest) => (v) => Array.isArray(v) && v.length > 0 && v.every(itemTest);
const withText = (field) => (item) => isObject(item) && isFilled(item[field]);

export const AI_CONTRACTS = Object.freeze({
  // Analizador de conversaciones (src/pages/Analyzer.jsx).
  analyzer_analysis: (r) => check(r, [
    ['diagnostico', isObject, 'objeto'],
    ['diagnostico.etapas_presentes', arrayOf(isText), 'lista'],
    ['diagnostico.etapas_ausentes', arrayOf(isText), 'lista'],
    ['diagnostico.mensajes_efectivos', arrayOf(isObject), 'lista de {mensaje, razon}'],
    ['diagnostico.mensajes_con_friccion', arrayOf(isObject), 'lista de {mensaje, razon}'],
    ['diagnostico.oportunidades_perdidas', arrayOf(isText), 'lista'],
    ['prediccion_lead', isObject, 'objeto'],
    ['prediccion_lead.interes_genuino', isFilled, 'texto'],
    ['prediccion_lead.senales_interes', arrayOf(isText), 'lista'],
    ['prediccion_lead.senales_alerta', arrayOf(isText), 'lista'],
    ['prediccion_lead.energia_a_invertir', isFilled, 'texto'],
    ['prediccion_lead.explicacion', isFilled, 'texto'],
    ['plan_accion', isObject, 'objeto'],
    ['plan_accion.siguiente_mensaje', isFilled, 'texto'],
    ['plan_accion.tecnica_recomendada', isFilled, 'texto'],
    ['puntuacion_setter', isObject, 'objeto'],
    ['puntuacion_setter.score', isNumberLike, 'número'],
    ['puntuacion_setter.nivel_set_aplicado', isFilled, 'texto'],
    ['puntuacion_setter.aprendizajes', nonEmptyArrayOf(isText), 'lista no vacía'],
  ]),
  // Informe con IA de la simulación (src/pages/SimulationReport.jsx).
  simulation_report: (r) => check(r, [
    ['puntuacion_global', isNumberLike, 'número'],
    ['resultado_sesion', isFilled, 'texto'],
    ['etapas_set', isObject, 'objeto'],
    ['errores_criticos', arrayOf(isText), 'lista'],
    ['que_hizo_muy_bien', arrayOf(isText), 'lista'],
    ['3_aprendizajes', nonEmptyArrayOf(isText), 'lista no vacía'],
    ['mensaje_motivacional', isFilled, 'texto'],
  ]),
  // Conversaciones reales: romper el hielo y reactivación (RealLeadConversation.jsx).
  real_lead_break_ice: (r) => check(r, [['aperturas', nonEmptyArrayOf(withText('texto')), 'lista no vacía de opciones con texto']]),
  real_lead_reactivation: (r) => check(r, [['reactivaciones', nonEmptyArrayOf(withText('texto')), 'lista no vacía de opciones con texto']]),
  // Briefing para el closer (BriefingModal.jsx).
  briefing: (r) => check(r, [
    ['briefing', isObject, 'objeto'],
    ['briefing.lead', isObject, 'objeto'],
    ['briefing.dolor_principal', isFilled, 'texto'],
    ['briefing.urgencia', isObject, 'objeto'],
    ['briefing.urgencia.nivel', isFilled, 'texto'],
    ['briefing.objeciones_probables', arrayOf(isObject), 'lista'],
    ['briefing.recursos_entregados', arrayOf(isObject), 'lista'],
    ['briefing.nota_estrategica', isFilled, 'texto'],
  ]),
  // Mensajes de seguimiento (FollowUpMessagePanel.jsx).
  follow_up: (r) => check(r, [['opciones', nonEmptyArrayOf(withText('texto')), 'lista no vacía de opciones con texto']]),
  // Value Builder (generateValueAsset): microactivo y 2 mensajes de entrega.
  value_asset: (r) => check(r, [
    ['titulo', isFilled, 'texto'],
    ['microactivo', isFilled, 'texto'],
    ['mensajes', (v) => Array.isArray(v) && v.length >= 2 && v.every(withText('texto')), 'al menos 2 mensajes con texto'],
  ]),
});

export const validateAiContract = (operation, value) => {
  const contract = AI_CONTRACTS[operation];
  return contract ? contract(value) : [];
};
