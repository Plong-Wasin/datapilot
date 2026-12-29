import { expect, test } from 'bun:test';
import type { ModelMessage } from '@tanstack/ai';
import { fitHistory } from './history.ts';

const exchange = (name: string): ModelMessage[] => [
  { role: 'user', content: name },
  {
    role: 'assistant',
    content: null,
    toolCalls: [{ id: name, type: 'function', function: { name: 't', arguments: '{}' } }],
  },
  { role: 'tool', toolCallId: name, content: 'x'.repeat(100) },
];
const question: ModelMessage = { role: 'user', content: 'now' };

test('a long history keeps the newest whole exchanges that fit', () => {
  const all = [exchange('a'), exchange('b'), exchange('c')];
  const size = JSON.stringify(exchange('a')).length;
  for (let max = 0; max <= size * 4; max++) {
    const kept = fitHistory(all, question, max);
    const exchanges = Math.min(3, Math.floor(max / size));
    expect(kept).toEqual([...all.slice(3 - exchanges).flat(), question]);
  }
});
