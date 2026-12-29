import type { UsagePriceInput, UsagePriceKey } from '@datapilot/contracts';
import { agentRuns, usageEntries, usagePrices, user, workspaces } from '@datapilot/db';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import {
  changeOrganization,
  type Db,
  type Executor,
  requireOrganization,
  requireWorkspace,
} from '../access/load.ts';
import type { AgentRun } from '../agent-runs/store.ts';
import { recordAudit } from '../audit/index.ts';

/** The one place that says which month a moment belongs to. */
export function monthOf(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit' })
    .formatToParts(at)
    .reduce<Record<string, string>>((found, { type, value }) => {
      found[type] = value;
      return found;
    }, {});
  return `${parts.year}-${parts.month}`;
}

type Spent = {
  organizationId: string;
  workspaceId: string | null;
  userId: string;
  kind: (typeof usageEntries.$inferInsert)['kind'];
  sourceId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** When the work was asked for. */
  at?: Date;
};

/** Adds tokens to the row of this work and model. */
export async function recordUsage(db: Executor, spent: Spent): Promise<void> {
  const { at = new Date(), workspaceId, ...fields } = spent;
  const [workspace] = workspaceId
    ? await db.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    : [];
  await db
    .insert(usageEntries)
    .values({
      ...fields,
      workspaceId: workspace?.id ?? null,
      month: monthOf(at, workspace?.timeZone ?? 'UTC'),
    })
    .onConflictDoUpdate({
      target: [usageEntries.sourceId, usageEntries.provider, usageEntries.model],
      set: {
        inputTokens: sql`${usageEntries.inputTokens} + excluded.input_tokens`,
        outputTokens: sql`${usageEntries.outputTokens} + excluded.output_tokens`,
      },
    });
}

/**
 * The tokens of one model call of a run, on the run and in its usage row together. The usage row
 * is written whether or not the run is still there: a cancelled or deleted one was charged too.
 */
export function recordRunTokens(
  db: Db,
  attempt: { run: AgentRun; where: SQL | undefined },
  used: { provider: string; model: string } | undefined,
  tokens: { inputTokens: number; outputTokens: number },
): Promise<void> {
  const { run, where } = attempt;
  return db.transaction(async (tx) => {
    await tx
      .update(agentRuns)
      .set({
        ...used,
        inputTokens: sql`${agentRuns.inputTokens} + ${tokens.inputTokens}`,
        outputTokens: sql`${agentRuns.outputTokens} + ${tokens.outputTokens}`,
      })
      .where(where);
    await recordUsage(tx, {
      organizationId: run.organizationId,
      workspaceId: run.workspaceId,
      userId: run.authorUserId,
      kind: 'run',
      sourceId: run.id,
      provider: used?.provider ?? '',
      model: used?.model ?? '',
      ...tokens,
      at: run.createdAt,
    });
  });
}

type Price = Omit<UsagePriceInput, 'provider' | 'model'>;
type Cost = { currency: string; amount: number };

type Entry = {
  workspaceId: string | null;
  userId: string;
  kind: string;
  sourceId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  month: string;
};

const keyOf = ({ provider, model }: { provider: string; model: string }) =>
  JSON.stringify([provider, model]);

const costOf = (price: Price, inputTokens: number, outputTokens: number) =>
  (inputTokens * price.inputPerMillion + outputTokens * price.outputPerMillion) / 1_000_000;

/** Tokens, and what they cost as one estimate for each currency. */
function summed(entries: Entry[], prices: Map<string, Price>) {
  const costs = new Map<string, number>();
  const runs = new Set<string>();
  const tests = new Set<string>();
  let inputTokens = 0;
  let outputTokens = 0;
  let unpricedTokens = 0;
  for (const entry of entries) {
    inputTokens += entry.inputTokens;
    outputTokens += entry.outputTokens;
    (entry.kind === 'model_test' ? tests : runs).add(entry.sourceId);
    const price = prices.get(keyOf(entry));
    if (!price) unpricedTokens += entry.inputTokens + entry.outputTokens;
    else {
      const amount = costOf(price, entry.inputTokens, entry.outputTokens);
      costs.set(price.currency, (costs.get(price.currency) ?? 0) + amount);
    }
  }
  return {
    inputTokens,
    outputTokens,
    runs: runs.size,
    tests: tests.size,
    unpricedTokens,
    costs: [...costs]
      .map(([currency, amount]): Cost => ({ currency, amount }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
  };
}

function grouped(entries: Entry[], by: (entry: Entry) => string) {
  const groups = new Map<string, [Entry, ...Entry[]]>();
  for (const entry of entries) {
    const found = groups.get(by(entry));
    if (found) found.push(entry);
    else groups.set(by(entry), [entry]);
  }
  return [...groups.values()];
}

const mostFirst = <T extends { inputTokens: number; outputTokens: number }>(rows: T[]) =>
  rows.sort((a, b) => b.inputTokens + b.outputTokens - a.inputTokens - a.outputTokens);

/**
 * Usage of the organization, for its owners and admins, or of one workspace, for whoever manages
 * it (D-7). Counts only: nothing a member wrote is read. Costs use the prices of now.
 */
export async function getUsage(
  db: Db,
  actor: Actor,
  options: { workspaceId?: string; month?: string } = {},
) {
  let workspaceId: string | undefined;
  if (options.workspaceId === undefined) requireOrganization(actor, 'usage.view');
  else {
    workspaceId = (await requireWorkspace(db, actor, options.workspaceId, 'usage.view')).id;
  }
  const inScope = and(
    eq(usageEntries.organizationId, actor.organizationId),
    workspaceId ? eq(usageEntries.workspaceId, workspaceId) : undefined,
  );
  const [entries, saved, people, spaces] = await Promise.all([
    db.select().from(usageEntries).where(inScope),
    db.select().from(usagePrices).where(eq(usagePrices.organizationId, actor.organizationId)),
    db
      .selectDistinct({ id: user.id, name: user.name })
      .from(usageEntries)
      .innerJoin(user, eq(user.id, usageEntries.userId))
      .where(inScope),
    db.select().from(workspaces).where(eq(workspaces.organizationId, actor.organizationId)),
  ]);

  const prices = new Map<string, Price>(
    saved.map((row) => [
      keyOf(row),
      {
        inputPerMillion: row.inputPerMillion,
        outputPerMillion: row.outputPerMillion,
        currency: row.currency,
      },
    ]),
  );
  const months = [...new Set(entries.map((entry) => entry.month))].sort().reverse();
  const month = options.month ?? months[0] ?? monthOf(new Date(), 'UTC');
  const shown = entries.filter((entry) => entry.month === month);
  const nameOf = (list: { id: string; name: string }[], id: string | null) =>
    list.find((each) => each.id === id)?.name ?? null;

  return {
    month,
    totals: summed(shown, prices),
    byMonth: months.map((each) => ({
      month: each,
      ...summed(
        entries.filter((entry) => entry.month === each),
        prices,
      ),
    })),
    byModel: mostFirst(
      grouped(shown, keyOf).map((group) => {
        const [{ provider, model }] = group;
        const { inputTokens, outputTokens } = summed(group, prices);
        const price = prices.get(keyOf(group[0])) ?? null;
        const cost = price && costOf(price, inputTokens, outputTokens);
        return { provider, model, inputTokens, outputTokens, price, cost };
      }),
    ),
    byWorkspace: mostFirst(
      grouped(shown, (entry) => entry.workspaceId ?? '').map((group) => ({
        workspaceId: group[0].workspaceId,
        name: nameOf(spaces, group[0].workspaceId),
        ...summed(group, prices),
      })),
    ),
    byMember: mostFirst(
      grouped(shown, (entry) => entry.userId).map((group) => ({
        userId: group[0].userId,
        name: nameOf(people, group[0].userId),
        ...summed(group, prices),
      })),
    ),
    /** Every model that was used or has a price, with its price now. */
    models: [
      ...new Map(
        [...entries, ...saved].map(({ provider, model }) => [
          keyOf({ provider, model }),
          { provider, model, price: prices.get(keyOf({ provider, model })) ?? null },
        ]),
      ).values(),
    ].sort((a, b) => keyOf(a).localeCompare(keyOf(b))),
  };
}

const priceTarget = ({ provider, model }: UsagePriceKey) => ({
  targetType: 'usage_price' as const,
  targetId: `${provider}:${model}`,
});

export function setUsagePrice(db: Db, actor: Actor, input: UsagePriceInput) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireOrganization(current, 'usage.price');
    const { provider, model, ...price } = input;
    await tx
      .insert(usagePrices)
      .values({ organizationId: current.organizationId, provider, model, ...price })
      .onConflictDoUpdate({
        target: [usagePrices.organizationId, usagePrices.provider, usagePrices.model],
        set: { ...price, updatedAt: sql`now()` },
      });
    await recordAudit(tx, current, {
      ...priceTarget(input),
      action: 'usage_price.saved',
      changedFields: ['inputPerMillion', 'outputPerMillion', 'currency'],
    });
  });
}

export function removeUsagePrice(db: Db, actor: Actor, key: UsagePriceKey) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireOrganization(current, 'usage.price');
    const removed = await tx
      .delete(usagePrices)
      .where(
        and(
          eq(usagePrices.organizationId, current.organizationId),
          eq(usagePrices.provider, key.provider),
          eq(usagePrices.model, key.model),
        ),
      )
      .returning();
    if (removed.length === 0) return;
    await recordAudit(tx, current, { ...priceTarget(key), action: 'usage_price.removed' });
  });
}
