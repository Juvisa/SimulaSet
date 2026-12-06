import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  INTERNAL_IDENTIFIERS, LEGACY_FALLBACK_OPENINGS, LEGACY_MODES, buildLegacyHistory, buildLegacyOpeningRequest, findCharacterProblems, validateLegacyTurn,
} from './legacyCharacter';
import {
  buildInboundSystemPrompt, buildOutboundSystemPrompt, buildPrimerContactoSystemPrompt, buildReactivacionSystemPrompt,
} from './prompts';
import { getMode } from './simulatorModes';

const PROJECT = { expertName: 'Dra. Ana Torres', niche: 'Odontólogos', promise: 'Agenda llena', price: '1.800 USD', avatarDescription: 'Odontólogo', commonObjections: 'Es caro', testimonials: [] };
const PROFILE = { nombre: 'Carlos Mendoza', tipNegocio: 'Consultorio', dolor: 'Agenda al 60 %', canal: 'WhatsApp', resistencia: 'alta', temperatura: 'frio', situacionReactivacion: 'no_show' };

// Respuestas REALES fuera de personaje (Haiku 4.5, comparación del 05/12/2026).
const BROKEN_REAL = [
  '¡Listo! Estoy en simulación como Dr. Carlos Mendoza Ruiz. Soy un lead en modo NO_SHOW (no asistí a la llamada anterior). Tengo resistencia alta, posible culpa/vergüenza, y agenda al 60%. Espero tu primer mensaje de reactivación.',
  'ESPERANDO PRIMER MENSAJE DEL SETTER',
];
// Respuestas REALES dentro del personaje (no deben marcarse), más casos límite.
const IN_CHARACTER = [
  '👋 Hola, ¿quién eres? No te conozco',
  '¿Hola? ¿Quién eres? No reconozco el número.',
  'Hola... sí, disculpa. Se me complicó todo esa semana y no supe cómo retomarlo. ¿Qué pasó con lo de la llamada?',
  'Hola, sí, vi que me dejaste agendar una llamada. Estaba viendo mi agenda y todavía no tengo muy claro qué vamos a ver exactamente.',
  'Mira, estoy ocupado ahora. Además, ya intenté con una agencia de marketing y no funcionó. ¿Cuánto cuesta exactamente?',
  'Mira, con todo respeto, eso suena a presión de vendedor. No voy a decidir nada hoy solo porque \'quedan 2 cupos\'.',
  'No, no mandes ningún link. No conozco tu propuesta ni a vos, y no pago nada a ciegas.',
  'NO ME INTERESA, GRACIAS.',
  'En el consultorio hacemos simulación digital de sonrisa y aun así la agenda va floja.',
  'Hace frío y la temperatura del consultorio no ayuda, jaja. ¿Qué me ibas a contar?',
  'Mi rol en la clínica es atender, no tengo tiempo para marketing.',
  'Ok, ahí estaré.',
  // Falsos positivos encontrados en la revisión previa a publicar (06/12/2026).
  'Ya pagué un coaching el año pasado y no me sirvió de nada.',
  '¿Esto es otro coaching de ventas?',
  'Hice un coaching con otra mentora y la verdad me fue bien, pero caro.',
  'Mi coach me dijo lo mismo. Coaching ya tuve suficiente, gracias.',
  '¿Eres un bot? Me escribes como un bot.',
  '¿Hablo con una persona o con una IA?',
  'Jaja no soy un bot, solo estoy ocupado.',
  'Mi correo es carlos_mendoza@gmail.com',
  'Te paso mi usuario: dra_ana_torres',
  'Escríbeme a no_show_dental@clinica.com si hace falta.',
  'Mi Instagram es @laura_mendez_fit',
  'Soy el prospecto ideal según ustedes, ¿no?',
  '¿O sea que soy un lead más para ti?',
  'Ah, ¿soy un prospecto para ustedes? Ok.',
  'Ese día tuve un no show con un paciente y me desordenó todo.',
  'La verdad estoy en modo supervivencia este mes.',
];

describe('apertura de Outbound, Inbound y Reactivación (reemplaza START_SIMULATION)', () => {
  it.each(LEGACY_MODES)('%s: consigna explícita, en la ficción, sin el texto técnico', (mode) => {
    const request = buildLegacyOpeningRequest(mode, PROJECT, PROFILE);
    expect(request).not.toMatch(/START_SIMULATION/);
    expect(request).toMatch(/no un mensaje del setter/);
    expect(request).toContain('Carlos Mendoza');
    expect(request).toContain('WhatsApp');
    expect(request).toMatch(/SOLO ese primer mensaje de chat/);
    // No expone los datos internos que el prospecto no debe revelar.
    expect(request).not.toMatch(/resistencia|temperatura|no_show/i);
  });

  it('Reactivación describe la situación elegida (no-show, canceló, lead frío)', () => {
    expect(buildLegacyOpeningRequest('reactivacion', PROJECT, PROFILE)).toMatch(/no te conectaste, sin avisar/);
    expect(buildLegacyOpeningRequest('reactivacion', PROJECT, { ...PROFILE, situacionReactivacion: 'cancelo' })).toMatch(/la cancelaste avisando/);
    expect(buildLegacyOpeningRequest('reactivacion', PROJECT, { ...PROFILE, situacionReactivacion: 'lead_frio' })).toMatch(/dejaste de responder/);
    expect(buildLegacyOpeningRequest('reactivacion', PROJECT, { ...PROFILE, situacionReactivacion: undefined })).toMatch(/no te conectaste/);
  });

  it('Inbound: agendó por un anuncio; Outbound: alguien desconocido le escribe', () => {
    expect(buildLegacyOpeningRequest('inbound', PROJECT, PROFILE)).toMatch(/Agendaste una llamada con el equipo de Dra\. Ana Torres/);
    expect(buildLegacyOpeningRequest('outbound', PROJECT, PROFILE)).toMatch(/Una persona que no conoces te acaba de escribir/);
  });
});

describe('conversación enviada al modelo en cada turno', () => {
  const messages = [
    { role: 'prospect', content: 'Hola, ¿quién habla?' },
    { role: 'setter', content: 'Hola, soy Laura del equipo de la Dra. Ana.' },
    { role: 'system', content: 'Error: algo' },
    { role: 'prospect', content: 'Ah, ok. ¿Qué necesitas?' },
  ];

  it.each(LEGACY_MODES)('%s: empieza con la consigna de apertura y termina con el mensaje nuevo del setter', (mode) => {
    const history = buildLegacyHistory({ mode, project: PROJECT, profile: PROFILE, messages, newSetterMessage: '¿Cómo va la agenda?' });
    expect(history[0]).toEqual({ role: 'user', content: buildLegacyOpeningRequest(mode, PROJECT, PROFILE) });
    expect(history.slice(1)).toEqual([
      { role: 'assistant', content: 'Hola, ¿quién habla?' },
      { role: 'user', content: 'Hola, soy Laura del equipo de la Dra. Ana.' },
      { role: 'assistant', content: 'Ah, ok. ¿Qué necesitas?' },
      { role: 'user', content: '¿Cómo va la agenda?' },
    ]);
    // Alterna roles y nunca termina en el prospecto (sin respuesta precargada).
    history.forEach((m, i) => expect(m.role).toBe(i % 2 === 0 ? 'user' : 'assistant'));
  });
});

describe('detección de respuestas fuera de personaje', () => {
  it.each(BROKEN_REAL)('marca la respuesta real rota: %s', (text) => {
    expect(findCharacterProblems(text).length).toBeGreaterThan(0);
  });

  it.each([
    ['vacía', ''], ['solo espacios', '   '], ['no es texto', null],
    ['se presenta como IA', 'Hola, soy una IA y voy a hacer de prospecto.'],
    ['revela el perfil', 'Ok. Tengo temperatura fría y resistencia media.'],
    ['revela la modalidad', 'Estoy en modo reactivación, escríbeme.'],
    ['identificador técnico', 'estado_lead: resistente'],
    ['JSON dentro del mensaje', '{"respuesta_prospecto": "hola"}'],
    ['habla de su personaje', 'Perfecto, en el papel de dentista te respondo.'],
    ['aviso de espera', 'Esperando tu mensaje…'],
    ['menciona la consigna', 'START_SIMULATION recibido'],
    ['dice que es una simulación', 'Recuerda que esto es una simulación de ventas.'],
    // Se conservan las fugas verdaderas tras afinar el detector.
    ['se declara bot', 'Soy un bot de prueba, escribe tu mensaje.'],
    ['habla como IA', 'Como IA, no puedo agendar llamadas reales.'],
    ['modelo de lenguaje', 'Recuerda que respondo con un modelo de lenguaje.'],
    ['se describe como lead técnico', 'Soy un prospecto frío y resistente, convénceme.'],
    ['lead en modo', 'Ok, actúo como lead en modo reactivación.'],
    ['situación interna', 'Perfil: no_show, sin avisar.'],
    ['situación interna en mayúsculas', 'Situación NO_SHOW, adelante.'],
    ['estado interno', 'Listo, quedo en sin_compromiso.'],
    ['clave del JSON entre comillas', 'Mi "respuesta_prospecto" es: hola'],
    ['campo del perfil', 'tipNegocio: consultorio dental'],
    ['coaching como etiqueta', 'Hola, ¿quién eres?\nCoaching: buen inicio, pero falta empatía.'],
    ['coaching en negrita', '**Coaching:** el setter fue directo.'],
    ['coaching para el setter', 'Aquí va el coaching para el setter: mejora la apertura.'],
    ['puntuación del mensaje', 'Puntuación del mensaje: 7/10'],
  ])('marca: %s', (_, text) => {
    expect(findCharacterProblems(text).length).toBeGreaterThan(0);
  });

  it('los nombres internos cubren todos los identificadores de los prompts de las 3 modalidades', () => {
    const builders = [buildOutboundSystemPrompt, buildInboundSystemPrompt, buildReactivacionSystemPrompt];
    const used = new Set(builders.flatMap((build) => [...build(PROJECT, PROFILE).matchAll(/\b[a-z]+(?:_[a-z]+)+\b/gi)].map((m) => m[0].toLowerCase())));
    const known = INTERNAL_IDENTIFIERS.map((id) => id.toLowerCase());
    expect([...used].filter((id) => !known.includes(id))).toEqual([]);
  });

  it.each(INTERNAL_IDENTIFIERS)('marca el nombre interno %s, pero no dentro de un correo', (id) => {
    expect(findCharacterProblems(`Ok, ${id}.`)).toContain('respuesta_prospecto contiene un identificador técnico');
    expect(findCharacterProblems(`Escríbeme a ${id}@correo.com`)).not.toContain('respuesta_prospecto contiene un identificador técnico');
  });

  it.each(IN_CHARACTER)('no marca un mensaje real del prospecto: %s', (text) => {
    expect(findCharacterProblems(text)).toEqual([]);
  });

  it('validateLegacyTurn revisa respuesta_prospecto del JSON', () => {
    expect(validateLegacyTurn({ respuesta_prospecto: 'Hola, ¿quién habla?', estado_lead: 'abierto' })).toEqual([]);
    expect(validateLegacyTurn({ respuesta_prospecto: BROKEN_REAL[1] })).not.toEqual([]);
    expect(validateLegacyTurn({ coaching: {} })).toEqual(['respuesta_prospecto vacía']);
    expect(validateLegacyTurn(null)).toEqual(['respuesta sin formato']);
  });
});

describe('aperturas de respaldo', () => {
  const PROMPTS = { outbound: buildOutboundSystemPrompt, inbound: buildInboundSystemPrompt, reactivacion: buildReactivacionSystemPrompt };
  it.each(LEGACY_MODES)('%s: dentro del personaje, con un estado válido de la modalidad que no cierra la sesión', (mode) => {
    const opening = LEGACY_FALLBACK_OPENINGS[mode];
    expect(findCharacterProblems(opening.respuesta_prospecto)).toEqual([]);
    const validStates = PROMPTS[mode](PROJECT, PROFILE).match(/(?:válidos son|válidos de estado_lead): (.+)/)[1].split('|').map((s) => s.trim());
    expect(validStates).toContain(opening.estado_lead);
    expect(getMode(mode).terminalStates).not.toContain(opening.estado_lead);
  });
});

describe('instrucciones del prospecto', () => {
  it.each([
    ['outbound', buildOutboundSystemPrompt], ['inbound', buildInboundSystemPrompt], ['reactivacion', buildReactivacionSystemPrompt],
  ])('%s incluye las reglas de personaje, antes del formato de respuesta', (_, build) => {
    const prompt = build(PROJECT, PROFILE);
    expect(prompt).toMatch(/REGLAS DE PERSONAJE \(obligatorias\)/);
    expect(prompt).toMatch(/SOLO el mensaje que Carlos Mendoza escribe en el chat/);
    expect(prompt.indexOf('REGLAS DE PERSONAJE')).toBeLessThan(prompt.indexOf('RESPONDE SIEMPRE EN ESTE JSON'));
  });

  it('Primer contacto NO cambia: no recibe estas reglas', () => {
    expect(buildPrimerContactoSystemPrompt(PROJECT, { ...PROFILE, encaje: 'alto' })).not.toMatch(/REGLAS DE PERSONAJE \(obligatorias\)/);
  });
});

describe('Simulator.jsx (código fuente)', () => {
  const source = readFileSync(new URL('../pages/Simulator.jsx', import.meta.url), 'utf8');

  it('ya no envía START_SIMULATION: usa la consigna de apertura y el historial coherente', () => {
    expect(source).not.toMatch(/content:\s*'START_SIMULATION'/);
    expect(source).toContain('buildLegacyOpeningRequest(mode, proj, fullProfile)');
    expect(source).toContain('buildLegacyHistory({');
  });

  it('el chat heredado valida cada respuesta; Primer contacto sigue con su propia llamada', () => {
    expect(source).toMatch(/CHAT_MODEL_OPTIONS = \{ model: 'haiku', maxTokens: 800, operation: 'simulator_turn', validate: validateLegacyTurn \}/);
    expect(source).toMatch(/const primerContactoCall = withNetworkRetry\(callClaude\);/);
  });
});
