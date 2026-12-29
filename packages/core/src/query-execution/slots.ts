import { querySlots } from '@datapilot/db';
import { and, eq, lte, sql } from 'drizzle-orm';
import { type DataDeps, type DataSource, ownerColumns } from '../data-sources/index.ts';

/** Time a query may need beyond its own timeout, to connect its cancel and roll back. */
const LEASE_MARGIN_MS = 10_000;

/**
 * Takes one of the data source's query slots, waiting a short while for one (Q7). Resolves to
 * the release function, or `undefined` when none came free. A slot that is never released, as
 * after a crash, expires by the database's clock.
 */
export async function acquireSlot(
  deps: Pick<DataDeps, 'db' | 'limits'>,
  source: DataSource,
): Promise<(() => Promise<void>) | undefined> {
  const { db, limits } = deps;
  const lease = limits.queryTimeoutMs + LEASE_MARGIN_MS;
  const until = Date.now() + limits.slotWaitMs;
  while (true) {
    const id = await db.transaction(async (tx) => {
      // Counting and taking are one step across all processes.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`datapilot:slot:${source.id}`}))`,
      );
      await tx
        .delete(querySlots)
        .where(and(eq(querySlots.dataSourceId, source.id), lte(querySlots.expiresAt, sql`now()`)));
      const taken = await tx.$count(querySlots, eq(querySlots.dataSourceId, source.id));
      if (taken >= limits.concurrency) return undefined;
      const [slot] = await tx
        .insert(querySlots)
        .values({
          ...ownerColumns(source),
          expiresAt: sql`now() + ${lease} * interval '1 millisecond'`,
        })
        .returning({ id: querySlots.id });
      return slot?.id;
    });
    if (id) {
      return async () => {
        await db.delete(querySlots).where(eq(querySlots.id, id));
      };
    }
    if (Date.now() >= until) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
