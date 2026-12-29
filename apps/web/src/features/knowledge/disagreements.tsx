// Approved knowledge that disagrees, or replaces other knowledge, and how to settle it (ticket 28).
import type { KnowledgeConflict, KnowledgeOverride } from '@datapilot/contracts';
import { Confirm } from '@/components/ui/confirm';
import { ErrorText, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { type Access, type Entry, itemApi, knowledgeApi, listItems, type Place } from './api';
import { placeOf } from './list';
import type { Nav } from './nav';
import { useWhere } from './parts';

type Named = { itemId: string; title: string };
type Disagreement =
  | { kind: 'conflict'; conflict: KnowledgeConflict }
  | { kind: 'override'; override: KnowledgeOverride };

const itemsOf = (found: Disagreement): Named[] =>
  found.kind === 'conflict'
    ? found.conflict.items
    : [found.override.item, found.override.overrides];

/**
 * Those of the workspace, or of one item when `itemId` is given. An item page only says them:
 * it has its own actions.
 */
export function Disagreements({
  place,
  access,
  nav,
  itemId,
  revision,
  onSettled,
}: {
  place: Place & { workspaceId: string };
  access: Access;
  nav: Nav;
  itemId?: string;
  /** Changes when the knowledge does, so that they are read again. */
  revision: string;
  onSettled?: () => Promise<unknown>;
}) {
  const k = useI18n().t.knowledge;
  const c = k.disagreements;
  const { busy, error, run } = useAction();
  const scope = useWhere();
  const loaded = useLoad(`disagreements/${place.workspaceId}/${itemId}/${revision}`, async () => {
    const [found, entries] = await Promise.all([
      call(knowledgeApi(place).conflicts.get()),
      listItems(place),
    ]);
    return { found, entries };
  });
  // The page stands without them; the failure is said, not hidden.
  if (loaded.error) return <ErrorText error={loaded.error} />;
  if (!loaded.data) return null;
  const { found, entries } = loaded.data;
  const all: Disagreement[] = [
    ...found.conflicts.map((conflict) => ({ kind: 'conflict' as const, conflict })),
    ...found.overrides.map((override) => ({ kind: 'override' as const, override })),
  ].filter((each) => !itemId || itemsOf(each).some((item) => item.itemId === itemId));
  if (all.length === 0) return null;

  const byId = new Map<string, Entry>(entries.map((entry) => [entry.id, entry]));
  const where = (id: string) => placeOf(byId.get(id) ?? { workspaceId: place.workspaceId }, place);
  const mayChange = (id: string) => (where(id).workspaceId ? access.write : access.organization);
  const mayDeprecate = (id: string) =>
    where(id).workspaceId ? access.approve : access.organization;
  const scopeOf = (id: string) => {
    const entry = byId.get(id);
    return entry ? scope(entry, entry.dataSourceName ?? undefined) : '';
  };
  const deprecate = (id: string) =>
    run(async () => {
      await call(itemApi(where(id), id).deprecate.post());
      await loaded.reload();
      await onSettled?.();
    });
  const link = ({ itemId: id, title }: Named) =>
    nav.link({ screen: 'item', place: where(id), itemId: id }, title);

  return (
    <Section title={c.title}>
      <ErrorText error={error} />
      <ul className="grid gap-3">
        {all.map((each) => {
          const items = itemsOf(each);
          return (
            <li
              key={JSON.stringify([each.kind, items.map((item) => item.itemId)])}
              className="grid min-w-0 gap-2 rounded-md border border-input p-3"
            >
              {each.kind === 'override' ? (
                <p className="font-medium [overflow-wrap:anywhere]">
                  {fill(c.overrides, {
                    item: each.override.item.title,
                    other: each.override.overrides.title,
                  })}
                </p>
              ) : (
                <>
                  <p className="font-medium">{c.reasons[each.conflict.reason]}</p>
                  <Differs conflict={each.conflict} />
                </>
              )}
              <ul className="grid gap-1">
                {items.map((item) => (
                  <li key={item.itemId} className="flex flex-wrap items-center gap-x-3">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{link(item)}</span>
                    {/* Two of one name are told apart by where they apply. */}
                    <span className="text-sm text-muted-foreground">{scopeOf(item.itemId)}</span>
                    {!itemId && mayChange(item.itemId)
                      ? nav.link(
                          { screen: 'edit', place: where(item.itemId), itemId: item.itemId },
                          fill(c.change, { name: item.title }),
                        )
                      : null}
                    {!itemId && mayDeprecate(item.itemId) ? (
                      <Confirm
                        label={c.deprecate}
                        name={fill(c.deprecateNamed, { name: item.title })}
                        consequence={k.deprecateConsequence}
                        confirmLabel={k.deprecateConfirm}
                        disabled={busy}
                        onConfirm={() => deprecate(item.itemId)}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
              {itemId ? null : (
                <p className="text-sm text-muted-foreground">
                  {each.kind === 'conflict' ? c.settle : c.settleOverride}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Differs({ conflict }: { conflict: KnowledgeConflict }) {
  const c = useI18n().t.knowledge.disagreements;
  const lines: { label: string; code: string }[] =
    conflict.reason === 'metric_sql'
      ? conflict.differs.sql.map((code, at) => ({ label: conflict.items[at]?.title ?? '', code }))
      : conflict.reason === 'relationship_columns'
        ? conflict.differs.joins.map((join, at) => ({
            label: conflict.items[at]?.title ?? '',
            code: join.join('\n'),
          }))
        : [
            {
              label: conflict.items[0]?.title ?? '',
              code: conflict.differs.joins.flat().join('\n'),
            },
            { label: c.declared, code: conflict.differs.declared.join('\n') },
          ];
  return (
    <dl className="grid min-w-0 gap-2">
      {lines.map(({ label, code }) => (
        <div key={`${label}/${code}`} className="grid min-w-0 gap-1">
          <dt className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{label}</dt>
          <dd className="min-w-0">
            <pre className="whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-sm [overflow-wrap:anywhere]">
              {code}
            </pre>
          </dd>
        </div>
      ))}
    </dl>
  );
}
