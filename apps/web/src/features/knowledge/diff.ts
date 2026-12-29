export type Part = { kind: 'same' | 'removed' | 'added'; text: string };

// Thai has no spaces between words, so splitting on them would mark whole sentences.
const words = new Intl.Segmenter('th', { granularity: 'word' });
const split = (text: string) => Array.from(words.segment(text), (each) => each.segment);

/** Past this many comparisons the changed middle is shown as one removal and one addition. */
const LIMIT = 4_000_000;

/** What happened to `before` to make it `after`, word by word. */
export function difference(before: string, after: string): Part[] {
  const a = split(before);
  const b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) {
    end += 1;
  }
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);

  const parts: Part[] = [];
  const add = (kind: Part['kind'], text: string) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  add('same', a.slice(0, start).join(''));

  if (left.length * right.length > LIMIT) {
    add('removed', left.join(''));
    add('added', right.join(''));
  } else {
    // The longest common subsequence, filled from the end so that it is read from the start.
    const width = right.length + 1;
    const length = new Uint32Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i -= 1) {
      for (let j = right.length - 1; j >= 0; j -= 1) {
        length[i * width + j] =
          left[i] === right[j]
            ? (length[(i + 1) * width + j + 1] as number) + 1
            : Math.max(length[(i + 1) * width + j] as number, length[i * width + j + 1] as number);
      }
    }
    let i = 0;
    let j = 0;
    let removed = '';
    let added = '';
    const flush = () => {
      add('removed', removed);
      add('added', added);
      removed = '';
      added = '';
    };
    while (i < left.length || j < right.length) {
      if (i < left.length && j < right.length && left[i] === right[j]) {
        flush();
        add('same', left[i] as string);
        i += 1;
        j += 1;
      } else if (
        j >= right.length ||
        (i < left.length &&
          (length[(i + 1) * width + j] as number) >= (length[i * width + j + 1] as number))
      ) {
        removed += left[i];
        i += 1;
      } else {
        added += right[j];
        j += 1;
      }
    }
    flush();
  }
  add('same', a.slice(a.length - end).join(''));
  return parts;
}
