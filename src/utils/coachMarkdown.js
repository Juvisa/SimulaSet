// Analizador mínimo de Markdown para las respuestas de SET Coach.
//
// Devuelve una estructura de datos (bloques e inline) que el componente
// CoachMarkdown convierte en elementos React. Nunca produce HTML: todo el
// texto termina como nodo de texto de React, que lo escapa siempre. Así, si la
// IA (o un mensaje pegado por el setter) incluye etiquetas como <script>, se
// muestran literalmente y no se ejecutan.
//
// Soporta lo que el modelo usa en la práctica:
//   - títulos (#, ##, ###…)        → bloque "heading" (se muestra en negrita)
//   - **negrita** y __negrita__    → "strong"
//   - *cursiva*                    → "em"
//   - listas con -, * o •          → "ul"
//   - listas con 1. o 1)           → "ol"
//   - `código`                     → texto sin las comillas invertidas
//   - bloques ``` … ```            → "code": recuadro con el texto literal
//   - separadores (---, ***)       → se omiten
//   - citas (> texto)              → texto normal
// Cualquier otra sintaxis se conserva como texto. Un asterisco suelto
// («5 * 3», «precio*») no se interpreta como formato.
//
// Sin expresiones con lookbehind: Safari < 16.4 no las soporta y un error de
// sintaxis en este módulo rompería toda la app.

const HEADING_RE = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const HR_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const UL_RE = /^\s*[-*•+]\s+(.*)$/;
const OL_RE = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const FENCE_RE = /^\s{0,3}(```|~~~)/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR_RE = /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/;

const isSpace = (ch) => ch === undefined || /\s/.test(ch);
const isWordChar = (ch) => ch !== undefined && /[0-9A-Za-zÀ-ÖØ-öø-ÿ]/.test(ch);

// Busca el cierre de un delimitador doble (** o __) a partir de `from`.
// El contenido no puede empezar ni terminar con espacio.
const findDoubleClose = (text, from, marker) => {
  if (isSpace(text[from])) return -1;
  let j = text.indexOf(marker, from + 1);
  while (j !== -1) {
    if (!isSpace(text[j - 1])) return j;
    j = text.indexOf(marker, j + 1);
  }
  return -1;
};

// Busca el cierre de una cursiva con un solo asterisco.
const findSingleClose = (text, from) => {
  if (isSpace(text[from]) || text[from] === '*') return -1;
  for (let j = from + 1; j < text.length; j += 1) {
    if (text[j] !== '*') continue;
    if (text[j + 1] === '*') { j += 1; continue; }
    if (isSpace(text[j - 1])) continue;
    if (isWordChar(text[j + 1])) continue;
    return j;
  }
  return -1;
};

export const parseInline = (text, { allowStrong = true } = {}) => {
  const nodes = [];
  let buffer = '';
  const flush = () => {
    if (buffer) nodes.push({ type: 'text', value: buffer });
    buffer = '';
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const pair = text.slice(i, i + 2);

    if (allowStrong && (pair === '**' || pair === '__') && !isWordChar(text[i - 1])) {
      const close = findDoubleClose(text, i + 2, pair);
      if (close !== -1) {
        flush();
        nodes.push({ type: 'strong', children: parseInline(text.slice(i + 2, close), { allowStrong: false }) });
        i = close + 2;
        continue;
      }
    }

    if (ch === '*' && text[i + 1] !== '*' && text[i - 1] !== '*' && !isWordChar(text[i - 1])) {
      const close = findSingleClose(text, i + 1);
      if (close !== -1) {
        flush();
        nodes.push({ type: 'em', children: [{ type: 'text', value: text.slice(i + 1, close) }] });
        i = close + 1;
        continue;
      }
    }

    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1) {
        buffer += text.slice(i + 1, close);
        i = close + 1;
        continue;
      }
    }

    buffer += ch;
    i += 1;
  }
  flush();
  return nodes;
};

export const parseCoachMarkdown = (input) => {
  const text = typeof input === 'string' ? input.replace(/\r\n?/g, '\n') : '';
  const blocks = [];
  let paragraph = null;
  let list = null;

  const closeParagraph = () => { paragraph = null; };
  const closeList = () => { list = null; };

  let code = null;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');

    // Bloque ``` … ```: el modelo lo usa para los mensajes listos para copiar.
    // Se conserva tal cual (saltos de línea incluidos), sin interpretar nada.
    if (FENCE_RE.test(line)) {
      if (code) { code = null; } else {
        closeParagraph(); closeList();
        code = { type: 'code', lines: [] };
        blocks.push(code);
      }
      continue;
    }
    if (code) { code.lines.push(rawLine.replace(/\s+$/, '')); continue; }

    if (!line.trim()) { closeParagraph(); closeList(); continue; }
    if (HR_RE.test(line)) { closeParagraph(); closeList(); continue; }

    // Tabla (| a | b |): la ventana es angosta, así que cada fila se muestra
    // como una línea con sus celdas separadas por « · »; la fila separadora
    // (|---|---|) se omite y la primera fila (encabezado) va en negrita.
    if (TABLE_ROW_RE.test(line)) {
      if (TABLE_SEPARATOR_RE.test(line)) continue;
      closeList();
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).filter(Boolean);
      const isHeader = !paragraph || !paragraph.table;
      if (isHeader) { paragraph = { type: 'paragraph', lines: [], table: true }; blocks.push(paragraph); }
      const row = parseInline(cells.join(' · '));
      paragraph.lines.push(isHeader ? [{ type: 'strong', children: row }] : row);
      continue;
    }
    if (paragraph?.table) closeParagraph();

    const heading = line.match(HEADING_RE);
    if (heading) {
      closeParagraph(); closeList();
      if (heading[1]) blocks.push({ type: 'heading', children: parseInline(heading[1]) });
      continue;
    }

    const ul = line.match(UL_RE);
    const ol = ul ? null : line.match(OL_RE);
    if (ul || ol) {
      closeParagraph();
      const type = ul ? 'ul' : 'ol';
      if (!list || list.type !== type) {
        list = { type, items: [] };
        if (ol) list.start = Number(ol[1]);
        blocks.push(list);
      }
      list.items.push(parseInline(ul ? ul[1] : ol[2]));
      continue;
    }

    const quote = line.match(QUOTE_RE);
    const content = quote ? quote[1] : line.trim();

    // Una línea con sangría justo después de un ítem continúa ese ítem.
    if (list && /^\s+/.test(rawLine) && !quote) {
      const last = list.items[list.items.length - 1];
      last.push({ type: 'break' }, ...parseInline(content));
      continue;
    }

    closeList();
    if (!paragraph) {
      paragraph = { type: 'paragraph', lines: [] };
      blocks.push(paragraph);
    }
    paragraph.lines.push(parseInline(content));
  }

  // Bloques de código vacíos (```\n```) no se muestran.
  return blocks.filter((b) => b.type !== 'code' || b.lines.some((l) => l.trim()));
};
