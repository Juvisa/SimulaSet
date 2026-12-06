import { Fragment } from 'react';
import { parseCoachMarkdown } from '../utils/coachMarkdown';

// Muestra una respuesta de SET Coach con formato básico (títulos, negritas,
// cursivas y listas). Solo crea elementos React a partir de la estructura que
// devuelve parseCoachMarkdown: no inserta HTML, así que el contenido de la IA
// nunca se ejecuta.

const renderInline = (nodes) => nodes.map((node, index) => {
  if (node.type === 'strong') return <strong key={index} className="font-black">{renderInline(node.children)}</strong>;
  if (node.type === 'em') return <em key={index}>{renderInline(node.children)}</em>;
  if (node.type === 'break') return <br key={index} />;
  return <Fragment key={index}>{node.value}</Fragment>;
});

const CoachMarkdown = ({ text }) => {
  const blocks = parseCoachMarkdown(text);
  return (
    <div className="space-y-2">
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          return <p key={index} className="font-black">{renderInline(block.children)}</p>;
        }
        if (block.type === 'code') {
          // Mensaje listo para copiar: texto literal, con sus saltos de línea.
          return (
            <div key={index} className="whitespace-pre-wrap break-words rounded-lg border border-border-subtle bg-bg-card px-2.5 py-2">
              {block.lines.join('\n')}
            </div>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={index} className="list-disc space-y-1 pl-4">
              {block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={index} start={block.start} className="list-decimal space-y-1 pl-4">
              {block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}
            </ol>
          );
        }
        return (
          <p key={index}>
            {block.lines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 && <br />}
                {renderInline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
};

export default CoachMarkdown;
