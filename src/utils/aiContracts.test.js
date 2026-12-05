import { describe, expect, it } from 'vitest';
import { AI_CONTRACTS, extractJsonObject, validateAiContract } from './aiContracts.js';

describe('extractJsonObject', () => {
  it.each([
    ['JSON puro', '{"a":1}', { a: 1 }],
    ['con espacios', '  {"a":1}\n', { a: 1 }],
    ['bloque ```json', '```json\n{"a":1}\n```', { a: 1 }],
    ['texto antes y después', 'Claro: {"a":{"b":"x"}} ¡listo!', { a: { b: 'x' } }],
    ['llaves dentro de cadenas', 'Nota {"t":"usa {nombre} y }"}', { t: 'usa {nombre} y }' }],
    ['texto posterior con llave suelta', '{"a":1} y luego }', { a: 1 }],
    ['llave suelta antes del objeto', 'Ojo { nota\n{"a":1}', { a: 1 }],
    ['comillas escapadas', '{"t":"dijo \\"hola\\""}', { t: 'dijo "hola"' }],
  ])('%s', (_, text, expected) => expect(extractJsonObject(text)).toEqual(expected));

  it.each([
    ['vacío', ''],
    ['nulo', null],
    ['sin JSON', 'Lo siento'],
    ['JSON cortado', '{"a": {"b": [1, 2'],
    ['lista en lugar de objeto', '[1,2]'],
  ])('%s → null', (_, text) => expect(extractJsonObject(text)).toBeNull());
});

describe('contratos por pantalla', () => {
  it('cada contrato rechaza un objeto vacío y nombra los campos faltantes', () => {
    for (const [name, contract] of Object.entries(AI_CONTRACTS)) {
      const problems = contract({});
      expect(problems.length, name).toBeGreaterThan(0);
      expect(problems.every((p) => p.includes(':')), name).toBe(true);
    }
  });
  it('operación sin contrato (chat del simulador): no se valida (comportamiento de siempre)', () => {
    expect(validateAiContract('simulator_turn', { cualquier: 'cosa' })).toEqual([]);
  });
  it('score numérico como texto se acepta (la pantalla lo muestra igual); listas vacías opcionales también', () => {
    const value = {
      diagnostico: { etapas_presentes: [], etapas_ausentes: [], mensajes_efectivos: [], mensajes_con_friccion: [], oportunidades_perdidas: [] },
      prediccion_lead: { interes_genuino: 'No', senales_interes: [], senales_alerta: [], energia_a_invertir: 'Bajo', explicacion: 'x' },
      plan_accion: { siguiente_mensaje: 'm', tecnica_recomendada: 't' },
      puntuacion_setter: { score: '40', nivel_set_aplicado: 'S', aprendizajes: ['a'] },
    };
    expect(validateAiContract('analyzer_analysis', value)).toEqual([]);
  });
});
