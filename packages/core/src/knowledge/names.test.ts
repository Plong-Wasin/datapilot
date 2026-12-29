// What a screen says about an item: who wrote and approved it, and which data source it is about.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDatabase, type TestDatabase } from '@datapilot/db/testing';
import { getKnowledge, listKnowledge, retrievableKnowledge } from './index.ts';
import { createKnowledgeWorld, term, write } from './testing.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(async () => {
  await database.drop();
});

test('an item names its author, its approver and its data source', async () => {
  const world = await createKnowledgeWorld(database);
  const source = await world.source();
  const { id } = await write(world, term('Net sales', { dataSourceId: source.id }));
  const { admin, viewer } = world.people;

  const item = await getKnowledge(world.db, viewer, world.workspaceId, id);
  const [version] = item.versions;
  expect(version?.authorName).toBeString();
  expect(version?.reviewerName).toBe(version?.authorName as string);
  expect(Object.keys(item.sourceNames)).toEqual([source.id]);

  const [entry] = await listKnowledge(world.db, admin, world.workspaceId);
  expect(entry?.approvedByName).toBe(version?.reviewerName as string);
  expect(entry?.dataSourceName).toBe(item.sourceNames[source.id] as string);
});

test('what an answer may rest on carries no names of people', async () => {
  const world = await createKnowledgeWorld(database);
  await write(world, term('Margin'));
  const [found] = await retrievableKnowledge(world.db, world.people.admin, world.workspaceId);
  expect(found).toBeDefined();
  expect(found).not.toHaveProperty('approvedByName');
});
