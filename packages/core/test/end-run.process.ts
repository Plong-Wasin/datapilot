// A process of its own for the R1 test: connects, waits for the word, then tries to end the run.
import { createDb } from '@datapilot/db';
import { type Ending, endRun } from '../src/agent-runs/store.ts';

const [url = '', runId = '', status = ''] = process.argv.slice(2);
const database = createDb(url, { max: 1 });
await database.ping();
console.log('ready');
for await (const _ of console) break;
const ending: Ending =
  status === 'completed'
    ? { status, answer: 'done', transcript: '[]' }
    : status === 'failed'
      ? { status, code: 'internal', message: 'no' }
      : { status: 'cancelled' };
console.log(String(await endRun(database.db, runId, ending)));
await database.close();
process.exit(0);
