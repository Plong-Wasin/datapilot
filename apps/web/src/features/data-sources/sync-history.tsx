import { useTimeZone } from '@/components/shell/organization-context';
import { Rows, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import type { Schema, Sync } from './api';
import { Reason } from './reason';

type Name = { schema: string; name: string };
type Difference = {
  added: Name[];
  removed: Name[];
  changed: (Name & {
    addedColumns: string[];
    removedColumns: string[];
    changedColumns: { name: string }[];
    keysChanged: boolean;
  })[];
};

const full = ({ schema, name }: Name) => `${schema}.${name}`;

function Changes({ difference }: { difference: Difference }) {
  const { t } = useI18n();
  const words = t.dataSources.history;
  const lines: string[] = [];
  if (difference.added.length) {
    lines.push(fill(words.added, { tables: difference.added.map(full).join(', ') }));
  }
  if (difference.removed.length) {
    lines.push(fill(words.removed, { tables: difference.removed.map(full).join(', ') }));
  }
  for (const table of difference.changed) {
    const parts = [
      table.addedColumns.length &&
        fill(words.addedColumns, { names: table.addedColumns.join(', ') }),
      table.removedColumns.length &&
        fill(words.removedColumns, { names: table.removedColumns.join(', ') }),
      table.changedColumns.length &&
        fill(words.changedColumns, { names: table.changedColumns.map((c) => c.name).join(', ') }),
      table.keysChanged && words.keysChanged,
    ].filter(Boolean);
    lines.push(`${fill(words.changed, { table: full(table) })} (${parts.join('; ')})`);
  }
  if (lines.length === 0) return <p className="text-muted-foreground">{words.same}</p>;
  return (
    <ul className="list-disc pl-5">
      {lines.map((line) => (
        <li key={line} className="break-words">
          {line}
        </li>
      ))}
    </ul>
  );
}

export function SyncHistory({ syncs, schema }: { syncs: Sync[]; schema: Schema | null }) {
  const { t, language } = useI18n();
  const words = t.dataSources.history;
  const time = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: useTimeZone(),
  });
  return (
    <Section title={words.title}>
      {syncs.length === 0 ? <p className="text-muted-foreground">{words.none}</p> : null}
      {schema ? (
        <div className="grid gap-1">
          <h3 className="font-medium">{words.difference}</h3>
          <Changes difference={schema.difference as Difference} />
        </div>
      ) : null}
      {syncs.length > 0 ? (
        <Rows>
          {syncs.slice(0, 10).map((sync) => (
            <li key={sync.id} className="py-3">
              <p>
                <time>{time.format(new Date(sync.createdAt))}</time>
                {' · '}
                <span className={sync.status === 'failed' ? 'text-destructive' : ''}>
                  {words[sync.status]}
                </span>
              </p>
              {sync.status === 'failed' ? (
                <div className="text-destructive">
                  <Reason code={sync.errorCode} message={sync.errorMessage} />
                </div>
              ) : null}
            </li>
          ))}
        </Rows>
      ) : null}
    </Section>
  );
}
