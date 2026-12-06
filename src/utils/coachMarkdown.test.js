import { describe, expect, it } from 'vitest';
import { parseCoachMarkdown, parseInline } from './coachMarkdown';

const text = (value) => ({ type: 'text', value });

describe('parseInline', () => {
  it('convierte **negrita** y __negrita__', () => {
    expect(parseInline('Di **esto** ya')).toEqual([
      text('Di '), { type: 'strong', children: [text('esto')] }, text(' ya'),
    ]);
    expect(parseInline('__clave__')).toEqual([{ type: 'strong', children: [text('clave')] }]);
  });

  it('convierte *cursiva*', () => {
    expect(parseInline('un *giro* suave')).toEqual([
      text('un '), { type: 'em', children: [text('giro')] }, text(' suave'),
    ]);
  });

  it('permite cursiva dentro de negrita', () => {
    expect(parseInline('**muy *claro* ya**')).toEqual([
      { type: 'strong', children: [text('muy '), { type: 'em', children: [text('claro')] }, text(' ya')] },
    ]);
    // «***» pegados es ambiguo: nunca debe perder texto.
    const ambiguous = JSON.stringify(parseInline('**muy *claro***'));
    expect(ambiguous).toContain('muy');
    expect(ambiguous).toContain('claro');
  });

  it('deja como texto los asteriscos sueltos', () => {
    for (const input of ['5 * 3 = 15', 'precio*', '* suelto', 'a ** b', '**sin cierre', 'x*y*z', '***']) {
      expect(parseInline(input)).toEqual([text(input)]);
    }
  });

  it('no convierte negrita con espacios en los bordes', () => {
    expect(parseInline('** hola **')).toEqual([text('** hola **')]);
  });

  it('no toca guiones bajos dentro de palabras', () => {
    expect(parseInline('mi_usuario__x')).toEqual([text('mi_usuario__x')]);
  });

  it('quita las comillas invertidas de `código`', () => {
    expect(parseInline('usa `hola` primero')).toEqual([text('usa hola primero')]);
  });
});

describe('parseCoachMarkdown', () => {
  it('convierte títulos de cualquier nivel en bloques heading sin #', () => {
    const blocks = parseCoachMarkdown('# Uno\n## Dos\n### **Tres** ###');
    expect(blocks).toEqual([
      { type: 'heading', children: [text('Uno')] },
      { type: 'heading', children: [text('Dos')] },
      { type: 'heading', children: [{ type: 'strong', children: [text('Tres')] }] },
    ]);
  });

  it('no trata #hashtag ni "# " vacío como título visible', () => {
    expect(parseCoachMarkdown('#hashtag')).toEqual([{ type: 'paragraph', lines: [[text('#hashtag')]] }]);
    expect(parseCoachMarkdown('#\nhola')).toEqual([{ type: 'paragraph', lines: [[text('#')], [text('hola')]] }]);
  });

  it('agrupa listas con viñetas (-, *, •)', () => {
    expect(parseCoachMarkdown('- uno\n* dos\n• tres')).toEqual([
      { type: 'ul', items: [[text('uno')], [text('dos')], [text('tres')]] },
    ]);
  });

  it('agrupa listas numeradas y conserva el número inicial', () => {
    expect(parseCoachMarkdown('3. tres\n4) cuatro')).toEqual([
      { type: 'ol', start: 3, items: [[text('tres')], [text('cuatro')]] },
    ]);
  });

  it('une la línea con sangría al ítem anterior', () => {
    expect(parseCoachMarkdown('- opción A\n  "Hola, ¿cómo vas?"')).toEqual([
      { type: 'ul', items: [[text('opción A'), { type: 'break' }, text('"Hola, ¿cómo vas?"')]] },
    ]);
  });

  it('separa párrafos por líneas en blanco y conserva saltos simples', () => {
    expect(parseCoachMarkdown('línea 1\nlínea 2\n\notro párrafo')).toEqual([
      { type: 'paragraph', lines: [[text('línea 1')], [text('línea 2')]] },
      { type: 'paragraph', lines: [[text('otro párrafo')]] },
    ]);
  });

  it('omite separadores y quita el > de las citas', () => {
    expect(parseCoachMarkdown('a\n---\n***\n> cita')).toEqual([
      { type: 'paragraph', lines: [[text('a')]] },
      { type: 'paragraph', lines: [[text('cita')]] },
    ]);
  });

  it('procesa una respuesta mixta típica de SET Coach', () => {
    const answer = [
      '## Diagnóstico',
      'El lead se frenó por **falta de urgencia** (fase 2).',
      '',
      '**Opciones de respuesta:**',
      '1. *"¿Qué tendría que pasar para decidirlo esta semana?"*',
      '2. "¿Qué parte te genera más dudas?"',
    ].join('\r\n');
    const blocks = parseCoachMarkdown(answer);
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'paragraph', 'ol']);
    expect(JSON.stringify(blocks)).not.toMatch(/\*\*|##/);
    expect(blocks[3].items[0]).toEqual([
      { type: 'em', children: [text('"¿Qué tendría que pasar para decidirlo esta semana?"')] },
    ]);
  });

  it('devuelve lista vacía para entradas vacías o no textuales', () => {
    expect(parseCoachMarkdown('')).toEqual([]);
    expect(parseCoachMarkdown(null)).toEqual([]);
    expect(parseCoachMarkdown(undefined)).toEqual([]);
    expect(parseCoachMarkdown({})).toEqual([]);
  });

  it('conserva el HTML como texto literal, sin interpretarlo', () => {
    const blocks = parseCoachMarkdown('<script>alert(1)</script>\n<img src=x onerror="alert(1)">');
    expect(blocks).toEqual([{
      type: 'paragraph',
      lines: [[text('<script>alert(1)</script>')], [text('<img src=x onerror="alert(1)">')]],
    }]);
  });

  it('conserva los bloques ``` como texto literal, sin interpretarlos', () => {
    expect(parseCoachMarkdown(['Prueba esto:', '```', '"Hola, **¿cómo vas?**"', '# no es título', '```', 'Listo'].join('\n'))).toEqual([
      { type: 'paragraph', lines: [[text('Prueba esto:')]] },
      { type: 'code', lines: ['"Hola, **¿cómo vas?**"', '# no es título'] },
      { type: 'paragraph', lines: [[text('Listo')]] },
    ]);
  });

  it('bloque ``` sin cierre: el resto es texto literal; bloques vacíos se omiten', () => {
    expect(parseCoachMarkdown('```js\nlínea')).toEqual([{ type: 'code', lines: ['línea'] }]);
    expect(parseCoachMarkdown('```\n```')).toEqual([]);
  });

  it('muestra las tablas fila por fila, sin barras ni separadores', () => {
    const blocks = parseCoachMarkdown(['| Fase | Qué hacer |', '|---|:---:|', '| S | **Rapport** |', 'Después'].join('\n'));
    expect(blocks).toEqual([
      { type: 'paragraph', table: true, lines: [
        [{ type: 'strong', children: [text('Fase · Qué hacer')] }],
        [text('S · '), { type: 'strong', children: [text('Rapport')] }],
      ] },
      { type: 'paragraph', lines: [[text('Después')]] },
    ]);
  });
});

