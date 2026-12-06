import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import CoachMarkdown from './CoachMarkdown';

const render = (text) => renderToStaticMarkup(<CoachMarkdown text={text} />);

describe('CoachMarkdown', () => {
  it('muestra títulos como texto destacado, sin #', () => {
    const html = render('## Diagnóstico\nTexto');
    expect(html).toContain('<p class="font-black">Diagnóstico</p>');
    expect(html).not.toContain('#');
  });

  it('muestra negritas y cursivas sin asteriscos', () => {
    const html = render('Usa **esta frase** con *calma*');
    expect(html).toContain('<strong class="font-black">esta frase</strong>');
    expect(html).toContain('<em>calma</em>');
    expect(html).not.toContain('*');
  });

  it('muestra listas con viñetas y numeradas', () => {
    expect(render('- uno\n- dos')).toContain('<ul class="list-disc space-y-1 pl-4"><li>uno</li><li>dos</li></ul>');
    expect(render('1. uno\n2. dos')).toContain('<ol start="1" class="list-decimal space-y-1 pl-4"><li>uno</li><li>dos</li></ol>');
  });

  it('conserva los saltos de línea dentro de un párrafo', () => {
    expect(render('a\nb')).toBe('<div class="space-y-2"><p>a<br/>b</p></div>');
  });

  it('muestra los símbolos sueltos tal cual', () => {
    expect(render('5 * 3 y precio*')).toContain('5 * 3 y precio*');
  });

  it('escapa cualquier intento de inyectar HTML', () => {
    const attacks = [
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '**<b onclick="x()">hola</b>**',
      '- <a href="javascript:alert(1)">clic</a>',
      '# <iframe src="https://evil.example"></iframe>',
    ];
    for (const attack of attacks) {
      const html = render(attack);
      expect(html).not.toMatch(/<(script|img|b |a |iframe)/i);
      expect(html).toContain('&lt;');
    }
  });

  it('muestra los bloques ``` en un recuadro con sus saltos de línea y escapados', () => {
    const html = render('```\n"¿Mañana o el miércoles?"\n<b>x</b>\n```');
    expect(html).toContain('<div class="whitespace-pre-wrap break-words rounded-lg border border-border-subtle bg-bg-card px-2.5 py-2">&quot;¿Mañana o el miércoles?&quot;\n&lt;b&gt;x&lt;/b&gt;</div>');
    expect(html).not.toContain('```');
  });

  it('respuesta real de SET Coach con Haiku 4.5 (títulos, separadores, negritas y bloques): sin símbolos visibles', () => {
    const answer = [
      '# Transición Casual → Agendamiento', '',
      '**El problema:** muchos setters se quedan hablando "amiguito" y nunca avanzan. No es que tengas que ser frío, sino **estratégico**.', '',
      '---', '', '## LA FÓRMULA (Fase 3 → Fase 4):', '',
      '**1. Cierra el diagnóstico con claridad:**', 'Cuando ya sabes su pain/desire, resume en 1 frase lo que entendiste.', '',
      '```', '"Ok, entonces básicamente lo que te frena es que no tienes ', 'claridad en [X], ¿es así?"', '```', '',
      '**Clave:** sé **intencional** con la pregunta de cierre.', '',
      '¿Dónde exactamente se frena tu conversación antes de llegar al agendamiento?',
    ].join('\n');
    const visible = render(answer).replace(/<[^>]+>/g, '\n');
    expect(visible).not.toMatch(/#|\*\*|```|^---$/m);
    expect(visible).toContain('Transición Casual → Agendamiento');
    expect(visible).toContain('claridad en [X], ¿es así?');
    expect(visible).toContain('¿Dónde exactamente se frena tu conversación');
  });

  it('no deja nada visible ante texto vacío', () => {
    expect(render('')).toBe('<div class="space-y-2"></div>');
  });
});

describe('SetCoachWidget (código fuente)', () => {
  const source = readFileSync(new URL('./SetCoachWidget.jsx', import.meta.url), 'utf8');

  it('usa CoachMarkdown solo para las respuestas de la IA', () => {
    expect(source).toContain('<CoachMarkdown text={msg.text} />');
    expect(source).toMatch(/msg\.role === 'user' \? \([\s\S]*?\{msg\.text\}[\s\S]*?\) : \([\s\S]*?<CoachMarkdown/);
  });

  it('no inserta HTML sin escapar', () => {
    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(readFileSync(new URL('./CoachMarkdown.jsx', import.meta.url), 'utf8')).not.toContain('dangerouslySetInnerHTML');
  });
});
