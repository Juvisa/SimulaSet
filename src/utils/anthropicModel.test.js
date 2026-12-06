import { afterEach, describe, expect, it, vi } from 'vitest';

// Sonnet 4.5 fue retirado por Anthropic el 30/11/2026: el frontend ya no debe
// pedirlo. Sin modelo explícito, el servidor usa el de la operación (Haiku 4.5).
// Además: manejo de respuestas cortadas, vacías, sin JSON o sin contrato.
vi.mock('./aiAuth.js', () => ({ getAiAuthHeaders: async () => ({ Authorization: 'Bearer prueba' }) }));
const {
  callClaude, requestClaude, extractConversationText, createSetEngineCaller, generateValueAsset,
  AiResponseError, AiRequestError, AI_RESPONSE_MESSAGES,
} = await import('./anthropic.js');

const ANALYSIS = {
  diagnostico: { etapas_presentes: ['S'], etapas_ausentes: ['E', 'T'], mensajes_efectivos: [{ mensaje: 'a', razon: 'b' }], mensajes_con_friccion: [], oportunidades_perdidas: ['x'] },
  prediccion_lead: { interes_genuino: 'Probablemente', senales_interes: ['s'], senales_alerta: [], energia_a_invertir: 'Medio', explicacion: 'e' },
  plan_accion: { siguiente_mensaje: 'Hola', tecnica_recomendada: 't', recurso_a_entregar: '', cuando_enviar: 'hoy', tipo_seguimiento: 'valor' },
  puntuacion_setter: { score: 65, nivel_set_aplicado: 'S', aprendizajes: ['a1', 'a2', 'a3'] },
};
const BRIEFING = { briefing: { lead: { nombre: 'Ana' }, dolor_principal: 'd', urgencia: { nivel: 'Medio', explicacion: 'e' }, objeciones_probables: [], recursos_entregados: [], nota_estrategica: 'n' } };

const sentBodies = [];
// Respuestas en orden: { text, stop_reason } o un objeto de error HTTP.
const stubReplies = (...replies) => vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
  sentBodies.push(JSON.parse(init.body));
  const reply = replies.shift();
  if (reply?.httpStatus) return { ok: false, status: reply.httpStatus, json: async () => ({ error: reply.error, code: reply.code }) };
  return { ok: true, status: 200, json: async () => ({ text: reply.text, stop_reason: reply.stop_reason ?? 'end_turn' }) };
}));
const json = (value, stop_reason = 'end_turn') => ({ text: JSON.stringify(value), stop_reason });

afterEach(() => { sentBodies.length = 0; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('modelo que pide el frontend', () => {
  it('callClaude sin modelo no envía "sonnet" (lo decide el servidor)', async () => {
    stubReplies(json(ANALYSIS));
    await expect(callClaude('sistema', [{ role: 'user', content: 'x' }], { maxTokens: 3000, operation: 'analyzer_analysis' })).resolves.toEqual(ANALYSIS);
    expect(sentBodies[0]).not.toHaveProperty('model');
    expect(sentBodies[0]).toMatchObject({ operation: 'analyzer_analysis', maxTokens: 3000 });
  });

  it('el reintento por JSON inválido tampoco envía "sonnet"', async () => {
    stubReplies({ text: 'sin json' }, json(BRIEFING));
    await callClaude('sistema', [{ role: 'user', content: 'x' }], { operation: 'briefing', maxTokens: 2500 });
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies.every((b) => !('model' in b))).toBe(true);
  });

  it('el chat del simulador sigue pidiendo Haiku explícitamente', async () => {
    stubReplies(json({ ok: true }));
    await callClaude('sistema', [{ role: 'user', content: 'x' }], { model: 'haiku', maxTokens: 800, operation: 'simulator_turn' });
    expect(sentBodies[0].model).toBe('haiku');
  });

  it('requestClaude (SET Engine, misión) no envía modelo', async () => {
    stubReplies({ text: 'texto' });
    await requestClaude({ operation: 'mission_evaluation', messages: [{ role: 'user', content: 'x' }], maxTokens: 1500 });
    expect(sentBodies[0]).not.toHaveProperty('model');
  });
});

describe('respuestas que no sirven: causa identificada y un solo reintento', () => {
  it('JSON dentro de ```json y con texto alrededor: se acepta sin reintentar', async () => {
    stubReplies({ text: `Aquí está:\n\`\`\`json\n${JSON.stringify(ANALYSIS)}\n\`\`\`\nSaludos {fin}` });
    await expect(callClaude('s', [{ role: 'user', content: 'x' }], { operation: 'analyzer_analysis', maxTokens: 3000 })).resolves.toEqual(ANALYSIS);
    expect(sentBodies).toHaveLength(1);
  });

  it('cortada por límite (max_tokens): reintenta con el doble y las MISMAS instrucciones', async () => {
    stubReplies({ text: '{"diagnostico": {"etapas_presentes": ["S"', stop_reason: 'max_tokens' }, json(ANALYSIS));
    await expect(callClaude('sistema original', [{ role: 'user', content: 'x' }], { operation: 'analyzer_analysis', maxTokens: 3000 })).resolves.toEqual(ANALYSIS);
    expect(sentBodies.map((b) => b.maxTokens)).toEqual([3000, 6000]);
    expect(sentBodies[1].systemPrompt).toBe('sistema original');
  });

  it('cortada dos veces: IA-CORTE (no «Respuesta inválida»)', async () => {
    quiet();
    stubReplies({ text: '{"a":', stop_reason: 'max_tokens' }, { text: '{"a":', stop_reason: 'max_tokens' });
    const error = await callClaude('s', [{ role: 'user', content: 'x' }], { operation: 'briefing', maxTokens: 2500 }).catch((e) => e);
    expect(error).toBeInstanceOf(AiResponseError);
    expect(error.kind).toBe('truncated');
    expect(error.message).toBe(AI_RESPONSE_MESSAGES.truncated);
    expect(sentBodies.map((b) => b.maxTokens)).toEqual([2500, 5000]);
  });

  it('sin los campos que necesita la pantalla: reintenta indicando qué faltó; si persiste, IA-CONTRATO', async () => {
    quiet();
    const incomplete = { ...ANALYSIS, plan_accion: { tecnica_recomendada: 't' } };
    stubReplies(json(incomplete), json(incomplete));
    const error = await callClaude('sistema', [{ role: 'user', content: 'x' }], { operation: 'analyzer_analysis', maxTokens: 3000 }).catch((e) => e);
    expect(error.kind).toBe('schema');
    expect(error.problems.join()).toMatch(/plan_accion.siguiente_mensaje/);
    expect(sentBodies[1].systemPrompt).toMatch(/^sistema\n.*plan_accion\.siguiente_mensaje/s);
    expect(sentBodies[1].maxTokens).toBe(3000);
  });

  it('lista con tipo equivocado (texto en lugar de lista) no pasa: la pantalla se rompería al recorrerla', async () => {
    quiet();
    const wrong = { ...ANALYSIS, prediccion_lead: { ...ANALYSIS.prediccion_lead, senales_interes: 'una sola señal' } };
    stubReplies(json(wrong), json(ANALYSIS));
    await expect(callClaude('s', [{ role: 'user', content: 'x' }], { operation: 'analyzer_analysis', maxTokens: 3000 })).resolves.toEqual(ANALYSIS);
  });

  it('respuesta vacía dos veces: IA-VACIA', async () => {
    quiet();
    stubReplies({ text: '' }, { text: '   ' });
    const error = await callClaude('s', [{ role: 'user', content: 'x' }], { operation: 'follow_up', maxTokens: 2000 }).catch((e) => e);
    expect(error.kind).toBe('empty');
    expect(error.message).toMatch(/IA-VACIA/);
  });

  it('texto sin JSON dos veces: IA-FORMATO', async () => {
    quiet();
    stubReplies({ text: 'Lo siento, no puedo' }, { text: 'Tampoco' });
    const error = await callClaude('s', [{ role: 'user', content: 'x' }], { operation: 'real_lead_break_ice', maxTokens: 2000 }).catch((e) => e);
    expect(error.kind).toBe('invalid_json');
    expect(error.message).toMatch(/IA-FORMATO/);
    expect(sentBodies).toHaveLength(2);
  });

  it('chat del simulador cortado: conserva el reintento de siempre (mismo límite, techo 800)', async () => {
    stubReplies({ text: '{"respuesta":', stop_reason: 'max_tokens' }, json({ respuesta: 'hola' }));
    await callClaude('s', [{ role: 'user', content: 'x' }], { model: 'haiku', maxTokens: 800, operation: 'simulator_turn' });
    expect(sentBodies.map((b) => b.maxTokens)).toEqual([800, 800]);
    expect(sentBodies[1].systemPrompt).toMatch(/JSON/);
  });

  it('rechazo de seguridad (stop_reason "refusal"): IA-RECHAZO sin reintentar', async () => {
    quiet();
    stubReplies({ text: '', stop_reason: 'refusal' });
    const error = await callClaude('s', [{ role: 'user', content: 'x' }], { operation: 'analyzer_analysis', maxTokens: 3000 }).catch((e) => e);
    expect(error).toBeInstanceOf(AiResponseError);
    expect(error.kind).toBe('refusal');
    expect(error.message).toMatch(/IA-RECHAZO/);
    expect(sentBodies).toHaveLength(1);
  });

  it('error del proveedor: sin reintento, con el mensaje y código del servidor', async () => {
    stubReplies({ httpStatus: 502, code: 'ai_unavailable', error: 'Esta herramienta de IA no está disponible… (código IA-PROVEEDOR)' });
    const error = await callClaude('s', [{ role: 'user', content: 'x' }], { operation: 'analyzer_analysis', maxTokens: 3000 }).catch((e) => e);
    expect(error).toBeInstanceOf(AiRequestError);
    expect(error.code).toBe('ai_unavailable');
    expect(sentBodies).toHaveLength(1);
  });
});

describe('extracción desde imagen', () => {
  const imageMessages = [{ role: 'user', content: [{ type: 'text', text: 'extrae' }] }];
  it('cortada: reintenta con el doble; si sigue cortada, IA-CORTE (no se analiza una conversación incompleta)', async () => {
    stubReplies({ text: 'Lead: hola', stop_reason: 'max_tokens' }, { text: 'Lead: hola', stop_reason: 'max_tokens' });
    const error = await extractConversationText(imageMessages).catch((e) => e);
    expect(error.kind).toBe('truncated');
    expect(sentBodies.map((b) => b.maxTokens)).toEqual([2000, 4000]);
  });
  it('vacía: IA-VACIA (antes se analizaba el texto de relleno «No se pudo extraer el texto»)', async () => {
    stubReplies({ text: '' });
    await expect(extractConversationText(imageMessages)).rejects.toMatchObject({ kind: 'empty' });
  });
  it('completa: devuelve el texto en una sola solicitud', async () => {
    stubReplies({ text: 'Setter: hola\nLead: hola' });
    await expect(extractConversationText(imageMessages)).resolves.toBe('Setter: hola\nLead: hola');
    expect(sentBodies).toHaveLength(1);
  });
});

describe('SET Engine y Value Builder', () => {
  it('SET Engine cortado: el reintento usa el doble de tokens (6000) con el mismo prompt', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ text: '{', stop_reason: 'max_tokens' })
      .mockResolvedValueOnce({ text: 'no json', stop_reason: 'end_turn' });
    await createSetEngineCaller(request)('prompt', [{ role: 'user', content: 'x' }], {}).catch(() => {});
    expect(request.mock.calls.map(([args]) => args.maxTokens)).toEqual([3000, 6000]);
    expect(request.mock.calls[1][0].systemPrompt).toBe('prompt');
  });

  it('Value Builder: un error del proveedor se muestra con su código (no se oculta tras un mensaje genérico)', async () => {
    stubReplies({ httpStatus: 502, code: 'ai_busy', error: 'La IA está recibiendo demasiadas solicitudes… (código IA-SATURADA)' });
    await expect(generateValueAsset({ expertName: 'X' })).rejects.toMatchObject({ code: 'ai_busy' });
  });
});

describe('validación propia de la pantalla (options.validate): prospecto fuera de personaje', () => {
  const validate = (value) => (/simulaci[oó]n/i.test(value.respuesta_prospecto || '') ? ['respuesta_prospecto menciona la simulación'] : []);
  const opts = { model: 'haiku', maxTokens: 800, operation: 'simulator_turn', validate };

  it('fuera de personaje: un reintento con la instrucción de corrección, mismo límite; devuelve la respuesta válida', async () => {
    stubReplies(json({ respuesta_prospecto: 'Estoy en simulación como Carlos' }), json({ respuesta_prospecto: 'Hola, ¿quién habla?' }));
    await expect(callClaude('sistema', [{ role: 'user', content: 'x' }], opts)).resolves.toEqual({ respuesta_prospecto: 'Hola, ¿quién habla?' });
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies.map((b) => b.maxTokens)).toEqual([800, 800]);
    expect(sentBodies[1].systemPrompt).toMatch(/^sistema\n/);
    expect(sentBodies[1].systemPrompt).toMatch(/se descartó porque "respuesta_prospecto" no era un mensaje de chat/);
    expect(sentBodies[1].systemPrompt).toMatch(/menciona la simulación/);
  });

  it('fuera de personaje dos veces: se descarta con IA-PERSONAJE (nunca llega al alumno)', async () => {
    quiet();
    stubReplies(json({ respuesta_prospecto: 'simulación' }), json({ respuesta_prospecto: 'otra simulación' }));
    const error = await callClaude('sistema', [{ role: 'user', content: 'x' }], opts).catch((e) => e);
    expect(error).toBeInstanceOf(AiResponseError);
    expect(error.kind).toBe('character');
    expect(error.message).toMatch(/IA-PERSONAJE/);
    expect(sentBodies).toHaveLength(2);
  });

  it('JSON inválido y luego fuera de personaje: sigue siendo como máximo 2 solicitudes', async () => {
    quiet();
    stubReplies({ text: 'no json' }, json({ respuesta_prospecto: 'simulación' }));
    const error = await callClaude('sistema', [{ role: 'user', content: 'x' }], opts).catch((e) => e);
    expect(error.kind).toBe('character');
    expect(sentBodies).toHaveLength(2);
  });

  it('rechazo de seguridad: no se valida ni se reintenta', async () => {
    quiet();
    stubReplies({ text: '', stop_reason: 'refusal' });
    const error = await callClaude('sistema', [{ role: 'user', content: 'x' }], opts).catch((e) => e);
    expect(error.kind).toBe('refusal');
    expect(sentBodies).toHaveLength(1);
  });

  it('sin validate (Primer contacto y demás funciones): el mismo contenido se acepta como siempre', async () => {
    stubReplies(json({ respuesta_prospecto: 'Estoy en simulación como Carlos' }));
    await expect(callClaude('sistema', [{ role: 'user', content: 'x' }], { model: 'haiku', maxTokens: 300, operation: 'simulator_turn' }))
      .resolves.toEqual({ respuesta_prospecto: 'Estoy en simulación como Carlos' });
    expect(sentBodies).toHaveLength(1);
  });
});
