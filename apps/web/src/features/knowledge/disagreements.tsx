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
  // Above the list only conflicts: an override is normal, and the row and item page say it.
  const shown = itemId ? all : all.filter((each) => each.kind === 'conflict');
  if (shown.length === 0) return null;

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
  // Two of one name are told apart by where they apply.
  const named = (item: Named) => (
    <>
      <span className="min-w-0 [overflow-wrap:anywhere]">{link(item)}</span>
      <span className="text-sm text-muted-foreground">{scopeOf(item.itemId)}</span>
    </>
  );

  const boxes = (each: Disagreement) =>
    itemsOf(each).map((item, at) => (
      <li
        key={item.itemId}
        data-entry
        className="grid min-w-0 gap-2 rounded-md border border-input p-3"
      >
        <p className="flex flex-wrap items-center gap-x-3">{named(item)}</p>
        {each.kind === 'conflict' ? <Code code={ofItem(each.conflict, at)} /> : null}
        <div className="flex flex-wrap items-start gap-2 empty:hidden">
          {mayChange(item.itemId)
            ? nav.link(
                { screen: 'edit', place: where(item.itemId), itemId: item.itemId },
                fill(c.change, { name: item.title }),
                'outline',
              )
            : null}
          {mayDeprecate(item.itemId) ? (
            <Confirm
              label={c.deprecate}
              name={fill(c.deprecateNamed, { name: item.title })}
              consequence={fill(k.deprecateConsequence, {
                name: item.title,
                where: scopeOf(item.itemId),
              })}
              confirmLabel={k.deprecateConfirm}
              disabled={busy}
              onConfirm={() => deprecate(item.itemId)}
            />
          ) : null}
        </div>
      </li>
    ));

  const said = (each: Disagreement) =>
    each.kind === 'override' ? (
      <p className="font-medium [overflow-wrap:anywhere]">
        {fill(c.overrides, {
          item: each.override.item.title,
          other: each.override.overrides.title,
        })}
      </p>
    ) : (
      <p className="font-medium">{c.reasons[each.conflict.reason]}</p>
    );
  const keyOf = (each: Disagreement) =>
    JSON.stringify([each.kind, itemsOf(each).map((item) => item.itemId)]);

  if (itemId) {
    return (
      <Section title={c.title}>
        <ul className="grid gap-3">
          {shown.map((each) => (
            <li key={keyOf(each)} className="grid min-w-0 gap-2 rounded-md border border-input p-3">
              {said(each)}
              {each.kind === 'conflict' ? <Differs conflict={each.conflict} /> : null}
              <ul className="grid gap-1">
                {itemsOf(each).map((item) => (
                  <li key={item.itemId} className="flex flex-wrap items-center gap-x-3">
                    {named(item)}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </Section>
    );
  }
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2 font-semibold text-notice-foreground">
        {shown.length === 1 ? c.one : fill(c.many, { count: String(shown.length) })}
      </summary>
      <div className="grid min-w-0 gap-6 pt-2">
        <ErrorText error={error} />
        {shown.map((each) => (
          <div key={keyOf(each)} className="grid min-w-0 gap-2">
            {said(each)}
            <ul className="grid gap-3">{boxes(each)}</ul>
            {each.kind === 'conflict' && each.conflict.reason === 'foreign_key' ? (
              <>
                <p className="text-sm text-muted-foreground">{c.declared}</p>
                <Code code={each.conflict.differs.declared.join('\n')} />
              </>
            ) : null}
            <p className="text-sm text-muted-foreground">{c.settle}</p>
          </div>
        ))}
      </div>
    </details>
  );
}

/** What this entry of a conflict says differently from the other. */
function ofItem(conflict: KnowledgeConflict, at: number) {
  if (conflict.reason === 'metric_sql') return conflict.differs.sql[at] ?? '';
  if (conflict.reason === 'relationship_columns') {
    return conflict.differs.joins[at]?.join('\n') ?? '';
  }
  return conflict.differs.joins.flat().join('\n');
}

function Code({ code }: { code: string }) {
  return (
    <pre className="whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-sm [overflow-wrap:anywhere]">
      {code}
    </pre>
  );
}

function Differs({ conflict }: { conflict: KnowledgeConflict }) {
  const c = useI18n().t.knowledge.disagreements;
  const lines = [
    ...conflict.items.map((item, at) => ({ label: item.title, code: ofItem(conflict, at) })),
    ...(conflict.reason === 'foreign_key'
      ? [{ label: c.declared, code: conflict.differs.declared.join('\n') }]
      : []),
  ];
  return (
    <dl className="grid min-w-0 gap-2">
      {lines.map(({ label, code }) => (
        <div key={`${label}/${code}`} className="grid min-w-0 gap-1">
          <dt className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{label}</dt>
          <dd className="min-w-0">
            <Code code={code} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
