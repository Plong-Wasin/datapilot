import { expect, test } from 'bun:test';

/** Test files run in processes of their own: so do these two, step by step together. */
function start(author: string) {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/isolation-process.ts`, author], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let text = '';
  return {
    async line() {
      while (!text.includes('\n')) {
        const { done, value } = await reader.read();
        if (done) throw new Error(`${author} ended early`);
        text += decoder.decode(value);
      }
      const end = text.indexOf('\n');
      const line = text.slice(0, end);
      text = text.slice(end + 1);
      return line;
    },
    goOn() {
      child.stdin.write('\n');
      child.stdin.flush();
    },
    ended: child.exited,
  };
}

test('a test process sees only its own rows while another writes the same table', async () => {
  const both = [start('file-a'), start('file-b')];
  const lines = () => Promise.all(both.map((each) => each.line()));
  for (const step of ['created', 'written']) {
    expect(await lines()).toEqual([step, step]);
    for (const each of both) each.goOn();
  }
  expect((await lines()).map((line) => JSON.parse(line))).toEqual([
    [{ author: 'file-a' }],
    [{ author: 'file-b' }],
  ]);
  expect(await Promise.all(both.map((each) => each.ended))).toEqual([0, 0]);
}, 60_000);
