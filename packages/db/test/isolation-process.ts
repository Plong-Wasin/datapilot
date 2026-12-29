// One of the two processes that `isolation.test.ts` starts. It says when it has done a step and
// goes on when it is told to.
import { createTestDatabase } from '../src/testing/index.ts';

const mine = process.argv[2] as string;
const told = console[Symbol.asyncIterator]();
const step = async (done: string) => {
  console.log(done);
  await told.next();
};

const database = await createTestDatabase();
try {
  await database.pool.query('create table shared_name (author text not null)');
  await step('created');
  await database.pool.query('insert into shared_name values ($1)', [mine]);
  await step('written');
  const { rows } = await database.pool.query('select author from shared_name');
  console.log(JSON.stringify(rows));
} finally {
  await database.drop();
}
process.exit(0);
