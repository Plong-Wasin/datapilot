import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { auditEntries } from '@datapilot/db';
import { createTestDatabase, type TestDatabase } from '@datapilot/db/testing';
import { and, asc, eq } from 'drizzle-orm';
import {
  approveKnowledgeVersion,
  deleteKnowledge,
  deprecateKnowledge,
  getKnowledge,
  reactivateKnowledge,
  rejectKnowledgeVersion,
  restoreKnowledgeVersion,
  saveKnowledgeVersion,
  submitKnowledgeVersion,
} from './index.ts';
import {
  createKnowledgeWorld,
  type KnowledgeWorld,
  readOf,
  refused,
  term,
  write,
} from './testing.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

const world = () => createKnowledgeWorld(database);

const read = (w: KnowledgeWorld, id: string, actor = w.people.admin) =>
  getKnowledge(w.db, actor, w.workspaceId, id);
const statuses = async (w: KnowledgeWorld, id: string) =>
  (await read(w, id)).versions.map((v) => `${v.number} ${v.status}`);
const edit = { title: 'Net sales', body: 'Sales after refunds.' };

describe('versions', () => {
  test('editing after approval keeps the approved version in use (K1)', async () => {
    const w = await world();
    const item = await write(w, term('Net sales'));
    const next = await saveKnowledgeVersion(w.deps, w.people.analyst, w.workspaceId, item.id, {
      ...edit,
      save: 'submit',
      read: await readOf(w.db, item.id),
    });
    const seen = await read(w, item.id);
    expect(seen.approvedVersionId).toBe(item.versionId);
    expect(seen.versions.find((v) => v.id === item.versionId)).toMatchObject({
      status: 'approved',
      body: 'What it means.',
      reviewerUserId: w.people.admin.userId,
      reviewedAt: expect.any(Date),
    });
    await approveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, next.versionId, {
      approvedVersionId: item.versionId,
    });
    expect(await statuses(w, item.id)).toEqual(['2 approved', '1 superseded']);
  });

  test('a draft is edited in place by its author, and then submitted', async () => {
    const w = await world();
    const item = await write(w, term('Churn', { save: 'draft' }), w.people.analyst);
    const again = await saveKnowledgeVersion(w.deps, w.people.analyst, w.workspaceId, item.id, {
      title: 'Churn',
      body: 'Lost customers.',
      save: 'draft',
      read: await readOf(w.db, item.id),
    });
    expect(again.versionId).toBe(item.versionId);
    await submitKnowledgeVersion(w.db, w.people.admin, w.workspaceId, item.id, item.versionId);
    expect((await read(w, item.id)).versions).toMatchObject([
      { status: 'pending', body: 'Lost customers.', authorUserId: w.people.analyst.userId },
    ]);
  });

  test('a save over someone else’s draft is a new version, and their text stays', async () => {
    const w = await world();
    const item = await write(w, term('Churn', { save: 'draft' }), w.people.analyst);
    const next = await saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, {
      title: 'Churn',
      body: 'Lost customers.',
      save: 'draft',
      read: await readOf(w.db, item.id),
    });
    expect(next.versionId).not.toBe(item.versionId);
    expect((await read(w, item.id)).versions).toMatchObject([
      { status: 'draft', body: 'Lost customers.', authorUserId: w.people.admin.userId },
      { status: 'superseded', body: 'What it means.', authorUserId: w.people.analyst.userId },
    ]);
    const mine = await read(w, item.id, w.people.analyst);
    expect(mine.versions.map((each) => each.mine)).toEqual([false, true]);
  });

  test('a second person is refused while a version waits; its author may replace it', async () => {
    const w = await world();
    const item = await write(w, term('AOV', { save: 'submit' }), w.people.analyst);
    const second = saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, {
      title: 'AOV',
      body: 'Another reading.',
      save: 'submit',
      read: await readOf(w.db, item.id),
    });
    await expect(second).rejects.toMatchObject({
      status: 409,
      code: 'KNOWLEDGE_PENDING',
      details: { itemId: item.id, versionId: item.versionId },
    });
    await saveKnowledgeVersion(w.deps, w.people.analyst, w.workspaceId, item.id, {
      title: 'AOV',
      body: 'Better.',
      save: 'submit',
      read: await readOf(w.db, item.id),
    });
    expect(await statuses(w, item.id)).toEqual(['2 pending', '1 superseded']);
  });

  test('an edit during review is recorded as the reviewer’s (K3)', async () => {
    const w = await world();
    const item = await write(w, term('Margin', { save: 'submit' }), w.people.analyst);
    await approveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, item.versionId, {
      approvedVersionId: null,
      edit: { title: 'Gross margin', body: 'Revenue less cost.' },
    });
    const { versions } = await read(w, item.id);
    expect(versions).toMatchObject([
      {
        status: 'approved',
        title: 'Gross margin',
        authorUserId: w.people.analyst.userId,
        reviewerUserId: w.people.admin.userId,
        reviewerEdited: true,
      },
      { status: 'superseded', title: 'Margin', body: 'What it means.', reviewerEdited: false },
    ]);
  });

  test('send back is a rejection with a note, and anyone who may write starts again', async () => {
    const w = await world();
    const item = await write(w, term('LTV', { save: 'submit' }), w.people.analyst);
    await rejectKnowledgeVersion(w.db, w.people.admin, w.workspaceId, item.id, item.versionId, {
      note: 'Say over which period.',
    });
    expect((await read(w, item.id)).versions).toMatchObject([
      {
        status: 'rejected',
        reviewNote: 'Say over which period.',
        reviewerUserId: w.people.admin.userId,
      },
    ]);
    const again = await restoreKnowledgeVersion(
      w.deps,
      w.people.analyst,
      w.workspaceId,
      item.id,
      item.versionId,
      { save: 'draft', read: await readOf(w.db, item.id) },
    );
    expect(await statuses(w, item.id)).toEqual(['2 draft', '1 rejected']);
    expect(again.versionId).not.toBe(item.versionId);
  });

  test('restore makes a new version from an old one and rewrites nothing (K4)', async () => {
    const w = await world();
    const item = await write(w, term('Net sales'));
    await saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, {
      ...edit,
      save: 'approve',
      read: await readOf(w.db, item.id),
    });
    const before = (await read(w, item.id)).versions;
    await restoreKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, item.versionId, {
      save: 'approve',
      read: await readOf(w.db, item.id),
    });
    const after = (await read(w, item.id)).versions;
    expect(after[0]).toMatchObject({ number: 3, status: 'approved', body: 'What it means.' });
    expect(after[2]).toEqual(before[1] as (typeof after)[number]);
    expect(after[1]).toEqual({ ...(before[0] as (typeof after)[number]), status: 'superseded' });
  });
});

describe('who approves (K2, K3)', () => {
  test('an organization item: owner or organization admin only', async () => {
    const w = await world();
    for (const actor of [w.people.admin, w.people.analyst, w.people.viewer]) {
      expect(await refused(write(w, term('Org word'), actor, 'organization'))).toBe(
        '403 FORBIDDEN',
      );
    }
    for (const [title, actor] of [
      ['By owner', w.people.owner],
      ['By admin', w.people.orgAdmin],
    ] as const) {
      expect(await refused(write(w, term(title), actor, 'organization'))).toBe('accepted');
    }
  });

  test('a workspace item: its admin or the owner; an analyst only proposes', async () => {
    const w = await world();
    expect(await refused(write(w, term('A'), w.people.analyst))).toBe('403 FORBIDDEN');
    expect(await refused(write(w, term('B'), w.people.viewer))).toBe('403 FORBIDDEN');
    expect(await refused(write(w, term('C'), w.people.orgAdmin))).toBe('403 FORBIDDEN');
    const item = await write(w, term('D', { save: 'submit' }), w.people.analyst);
    const approve = (actor: KnowledgeWorld['people']['admin']) =>
      approveKnowledgeVersion(w.deps, actor, w.workspaceId, item.id, item.versionId, {
        approvedVersionId: null,
      });
    expect(await refused(approve(w.people.analyst))).toBe('403 FORBIDDEN');
    expect(await refused(approve(w.people.owner))).toBe('accepted');
  });
});

describe('approval of what was read (K2)', () => {
  test('a superseded version, or a newer approval, answers 409', async () => {
    const w = await world();
    const item = await write(w, term('Refund', { save: 'submit' }), w.people.analyst);
    const newer = await saveKnowledgeVersion(w.deps, w.people.analyst, w.workspaceId, item.id, {
      title: 'Refund',
      body: 'Changed.',
      save: 'submit',
      read: await readOf(w.db, item.id),
    });
    const approve = (versionId: string, approvedVersionId: string | null) =>
      approveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, versionId, {
        approvedVersionId,
      });
    expect(await refused(approve(item.versionId, null))).toBe('409 KNOWLEDGE_MOVED');
    expect(await refused(approve(newer.versionId, item.versionId))).toBe('409 KNOWLEDGE_MOVED');
    expect(await refused(approve(newer.versionId, null))).toBe('accepted');
    expect(await refused(approve(newer.versionId, newer.versionId))).toBe('409 KNOWLEDGE_MOVED');
  });

  test('two approvals at once: one wins', async () => {
    const w = await world();
    const item = await write(w, term('Refund', { save: 'submit' }), w.people.analyst);
    const approve = (actor: KnowledgeWorld['people']['admin']) =>
      refused(
        approveKnowledgeVersion(w.deps, actor, w.workspaceId, item.id, item.versionId, {
          approvedVersionId: null,
        }),
      );
    const answers = await Promise.all([approve(w.people.admin), approve(w.people.owner)]);
    expect(answers.sort()).toEqual(['409 KNOWLEDGE_MOVED', 'accepted']);
  });
});

describe('conflicts, deletion and deprecation (K11, K13)', () => {
  test('the same type, scope and normalised title is refused', async () => {
    const w = await world();
    const item = await write(w, term('ยอด ขาย'));
    await expect(write(w, term('  ยอด   ขาย '))).rejects.toMatchObject({
      status: 409,
      code: 'KNOWLEDGE_CONFLICT',
      details: { itemId: item.id },
    });
    const source = await w.source();
    expect(await refused(write(w, term('ยอด ขาย', { type: 'rule' })))).toBe('accepted');
    expect(await refused(write(w, term('ยอด ขาย', { dataSourceId: source.id })))).toBe('accepted');
  });

  test('a rename into another item’s title is refused, and a rejected title is free', async () => {
    const w = await world();
    await write(w, term('One'));
    const other = await write(w, term('Two'));
    const rename = saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, other.id, {
      title: 'ONE',
      body: '',
      save: 'draft',
      read: await readOf(w.db, other.id),
    });
    expect(await refused(rename)).toBe('409 KNOWLEDGE_CONFLICT');
    const rejected = await write(w, term('Three', { save: 'submit' }), w.people.analyst);
    await rejectKnowledgeVersion(
      w.db,
      w.people.admin,
      w.workspaceId,
      rejected.id,
      rejected.versionId,
      {},
    );
    expect(await refused(write(w, term('Three')))).toBe('accepted');
  });

  test('only an item that was never approved can be deleted', async () => {
    const w = await world();
    const draft = await write(w, term('Draft', { save: 'draft' }), w.people.analyst);
    const approved = await write(w, term('Approved'));
    const remove = (id: string, actor = w.people.admin) =>
      refused(deleteKnowledge(w.db, actor, w.workspaceId, id));
    expect(await remove(draft.id, w.people.analyst)).toBe('403 FORBIDDEN');
    expect(await remove(draft.id)).toBe('accepted');
    expect(await refused(read(w, draft.id))).toBe('404 NOT_FOUND');
    expect(await remove(approved.id)).toBe('409 KNOWLEDGE_APPROVED');
  });

  test('deprecate rejects the pending version; make active again', async () => {
    const w = await world();
    const item = await write(w, term('Old'));
    const pending = await saveKnowledgeVersion(w.deps, w.people.analyst, w.workspaceId, item.id, {
      title: 'Old',
      body: 'New text.',
      save: 'submit',
      read: await readOf(w.db, item.id),
    });
    await deprecateKnowledge(w.db, w.people.admin, w.workspaceId, item.id);
    const seen = await read(w, item.id);
    expect(seen.state).toBe('deprecated');
    expect(seen.versions.find((v) => v.id === pending.versionId)?.status).toBe('rejected');
    const onDeprecated = saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, {
      ...edit,
      save: 'approve',
      read: await readOf(w.db, item.id),
    });
    expect(await refused(onDeprecated)).toBe('409 KNOWLEDGE_DEPRECATED');

    // The title is free while the item is deprecated, and then in the way.
    const successor = await write(w, term('Old'));
    const again = () => reactivateKnowledge(w.db, w.people.admin, w.workspaceId, item.id);
    expect(await refused(again())).toBe('409 KNOWLEDGE_CONFLICT');
    await deprecateKnowledge(w.db, w.people.admin, w.workspaceId, successor.id);
    expect(await refused(reactivateKnowledge(w.db, w.people.analyst, w.workspaceId, item.id))).toBe(
      '403 FORBIDDEN',
    );
    expect(await refused(again())).toBe('accepted');
    expect((await read(w, item.id)).state).toBe('active');
  });

  test('every write leaves an audit entry that names fields, never values', async () => {
    const w = await world();
    const item = await write(w, term('Audited', { save: 'draft' }));
    const at = [w.db, w.people.admin, w.workspaceId, item.id] as const;
    await submitKnowledgeVersion(...at, item.versionId);
    await rejectKnowledgeVersion(...at, item.versionId, { note: 'no' });
    const restored = await restoreKnowledgeVersion(
      w.deps,
      w.people.admin,
      w.workspaceId,
      item.id,
      item.versionId,
      { save: 'submit', read: await readOf(w.db, item.id) },
    );
    await approveKnowledgeVersion(
      w.deps,
      w.people.admin,
      w.workspaceId,
      item.id,
      restored.versionId,
      { approvedVersionId: null },
    );
    await deprecateKnowledge(...at);
    await reactivateKnowledge(...at);
    const entries = await w.db
      .select()
      .from(auditEntries)
      .where(and(eq(auditEntries.targetType, 'knowledge_item'), eq(auditEntries.targetId, item.id)))
      .orderBy(asc(auditEntries.id));
    expect(entries.map((entry) => entry.action)).toEqual([
      'knowledge.created',
      'knowledge.submitted',
      'knowledge.rejected',
      'knowledge.restored',
      'knowledge.approved',
      'knowledge.deprecated',
      'knowledge.reactivated',
    ]);
    expect(entries[0]?.changedFields).toContain('title');
    expect(JSON.stringify(entries)).not.toContain('Audited');
  });
});

describe('saving names what was read', () => {
  const save = (
    w: KnowledgeWorld,
    id: string,
    read: Awaited<ReturnType<typeof readOf>>,
    body: string,
    how: 'draft' | 'submit' | 'approve',
    actor = w.people.admin,
  ) =>
    saveKnowledgeVersion(w.deps, actor, w.workspaceId, id, {
      title: 'Net sales',
      body,
      save: how,
      read,
    });
  const moved = '409 KNOWLEDGE_MOVED';

  test('a save from an older approved version overwrites nothing', async () => {
    const w = await world();
    const item = await write(w, term('Net sales'));
    const read = await readOf(w.db, item.id);
    await save(w, item.id, read, 'A: excludes VAT', 'approve');
    for (const how of ['draft', 'submit', 'approve'] as const) {
      expect(await refused(save(w, item.id, read, 'B', how, w.people.owner))).toBe(moved);
    }
    const restore = restoreKnowledgeVersion(
      w.deps,
      w.people.admin,
      w.workspaceId,
      item.id,
      item.versionId,
      { save: 'approve', read },
    );
    expect(await refused(restore)).toBe(moved);
    expect(await statuses(w, item.id)).toEqual(['2 approved', '1 superseded']);
  });

  test('a draft changed by another is not overwritten', async () => {
    const w = await world();
    const item = await write(w, term('Net sales'));
    await save(w, item.id, await readOf(w.db, item.id), 'analyst draft', 'draft', w.people.analyst);
    const read = await readOf(w.db, item.id);
    await save(w, item.id, read, 'admin other draft', 'draft');
    expect(await refused(save(w, item.id, read, 'stale', 'draft', w.people.analyst))).toBe(moved);
    // Nor one that was made while they wrote.
    const none = { approvedVersionId: item.versionId, openVersion: null };
    expect(await refused(save(w, item.id, none, 'stale', 'draft', w.people.analyst))).toBe(moved);
  });

  test('a request without it is not accepted', async () => {
    const w = await world();
    const item = await write(w, term('Net sales'));
    const call = saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, {
      title: 'Net sales',
      body: '',
      save: 'draft',
    } as never);
    expect(await refused(call)).toBe('422 VALIDATION');
  });
});

test('a version that was rejected, not sent back, cannot be started again', async () => {
  const w = await world();
  const item = await write(w, term('CAC', { save: 'submit' }), w.people.analyst);
  await rejectKnowledgeVersion(w.db, w.people.admin, w.workspaceId, item.id, item.versionId, {});
  const again = restoreKnowledgeVersion(
    w.deps,
    w.people.admin,
    w.workspaceId,
    item.id,
    item.versionId,
    { save: 'draft', read: await readOf(w.db, item.id) },
  );
  expect(await refused(again)).toBe('409 KNOWLEDGE_REJECTED');
});
