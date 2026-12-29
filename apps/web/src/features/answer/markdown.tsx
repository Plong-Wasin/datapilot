// The Markdown a model may write: paragraphs, headings, lists, bold, italic and code. There is no
// way to make an element with an address, so an answer cannot send data anywhere. HTML tags are
// dropped, images are dropped, and a link keeps only its words.
import type { ReactNode } from 'react';

/** Removes everything that carries an address or markup. Code spans are kept as written. */
function strip(text: string): string {
  return text
    .split(/(`[^`\n]*`)/)
    .map((part, index) =>
      index % 2
        ? part
        : part
            .replace(/<!--[\s\S]*?(-->|$)/g, '')
            .replace(/<(script|style)\b[\s\S]*?(<\/\1\s*>|$)/gi, '')
            .replace(/<\/?[A-Za-z!?][^>]*>?/g, '')
            .replace(/!\[[^\]]*\](\([^)]*\)|\[[^\]]*\])?/g, '')
            .replace(/\[([^\]]*)\](\([^)]*\)|\[[^\]]*\])/g, '$1')
            .replace(/^ {0,3}\[[^\]]+\]:.*$/gm, ''),
    )
    .join('');
}

const INLINE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    const key = `${index}:${part}`;
    if (!(index % 2)) return part;
    if (part.startsWith('**')) return <strong key={key}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('*')) return <em key={key}>{part.slice(1, -1)}</em>;
    return (
      <code key={key} className="rounded bg-muted px-1 text-[0.9em]">
        {part.slice(1, -1)}
      </code>
    );
  });
}

const BULLET = /^\s*([-*+]|\d+[.)])\s+/;
const HEADING = /^#{1,6}\s+/;

function block(source: string, key: string): ReactNode {
  if (source.startsWith('```')) {
    return (
      <pre key={key} className="overflow-x-auto rounded-md bg-muted p-3 text-sm">
        <code>{source.replace(/^```.*\n?/, '').replace(/\n?```$/, '')}</code>
      </pre>
    );
  }
  const lines = strip(source)
    .split('\n')
    .filter((line) => line.trim());
  if (!lines.length) return null;
  if (lines.every((line) => BULLET.test(line))) {
    const List = /^\s*\d/.test(lines[0] as string) ? 'ol' : 'ul';
    return (
      <List key={key} className={`grid gap-1 pl-5 ${List === 'ol' ? 'list-decimal' : 'list-disc'}`}>
        {lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
          <li key={`${index}:${line}`}>{inline(line.replace(BULLET, ''))}</li>
        ))}
      </List>
    );
  }
  if (lines.length === 1 && HEADING.test(lines[0] as string)) {
    return (
      <p key={key} className="font-semibold">
        {inline((lines[0] as string).replace(HEADING, ''))}
      </p>
    );
  }
  return (
    <p key={key} className="whitespace-pre-line">
      {inline(lines.join('\n'))}
    </p>
  );
}

export function Markdown({ text }: { text: string }) {
  const blocks = text.split(/(```[\s\S]*?(?:```|$))|\n\s*\n/).filter(Boolean) as string[];
  return (
    <div className="grid max-w-prose gap-3 break-words">
      {blocks.map((source, index) => block(source, `${index}:${source.length}`))}
    </div>
  );
}
