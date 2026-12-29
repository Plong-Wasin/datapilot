import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Empty, ErrorText, Notice } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { type Place, type Schema, sourceApi } from './api';
import { Checkbox } from './controls';

const key = (table: { schema: string; name: string }) => JSON.stringify([table.schema, table.name]);

export function TableChooser(
  props: Place & { dataSourceId: string; schema: Schema; onSaved: (count: number) => void },
) {
  const { t } = useI18n();
  const words = t.dataSources.tables;
  const { tables, difference } = props.schema;
  const [chosen, setChosen] = useState(() => new Set(tables.filter((x) => x.allowed).map(key)));
  const [search, setSearch] = useState('');
  const { busy, error, run } = useAction();
  const allowable = (kind: string) => kind === 'table' || kind === 'view';
  const fresh = new Set(
    (difference as { added: { schema: string; name: string }[] }).added.map(key),
  );
  // On the first sync every table is new, which says nothing.
  const showNew = fresh.size < tables.length;
  const shown = tables.filter((table) =>
    `${table.schema}.${table.name}`.toLowerCase().includes(search.trim().toLowerCase()),
  );

  function set(which: typeof tables, on: boolean) {
    const next = new Set(chosen);
    for (const table of which) {
      if (!allowable(table.kind)) continue;
      if (on) next.add(key(table));
      else next.delete(key(table));
    }
    setChosen(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const picked = tables.filter((table) => chosen.has(key(table)));
    await run(async () => {
      await call(
        sourceApi(props, props.dataSourceId)['allowed-tables'].put({
          tables: picked.map(({ schema, name }) => ({ schema, name })),
        }),
      );
      props.onSaved(picked.length);
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-2 text-lg font-semibold">{words.legend}</legend>
        <p className="max-w-prose text-muted-foreground">{words.help}</p>
        {tables.some((table) => table.kind === 'view') ? <Notice>{words.viewNote}</Notice> : null}
        {tables.length === 0 ? (
          <Empty>{words.empty}</Empty>
        ) : (
          <>
            <Field
              type="search"
              label={words.search}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              // Enter in a search must not save the choice.
              onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
              className="max-w-sm"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => set(shown, true)}>
                {words.all}
              </Button>
              <Button variant="outline" onClick={() => set(shown, false)}>
                {words.none}
              </Button>
              <p role="status">{fill(words.chosen, { count: String(chosen.size) })}</p>
            </div>
            {shown.length === 0 ? <Empty>{words.noMatch}</Empty> : null}
            <ul className="divide-y divide-border border-y border-border">
              {shown.map((table) => {
                const full = `${table.schema}.${table.name}`;
                return (
                  <li key={key(table)} className="flex gap-2 py-2">
                    <Checkbox
                      aria-label={fill(words.allow, { table: full })}
                      checked={chosen.has(key(table))}
                      disabled={!allowable(table.kind)}
                      onChange={(event) => set([table], event.target.checked)}
                    />
                    <div className="min-w-0 flex-1 py-2">
                      <p className="font-medium break-all">
                        {full}
                        {showNew && fresh.has(key(table)) ? (
                          <span className="ml-2 rounded-sm bg-notice px-1 text-sm text-notice-foreground">
                            {words.isNew}
                          </span>
                        ) : null}
                      </p>
                      <p className="text-sm text-muted-foreground break-words">
                        {[
                          table.kind === 'view' ? words.view : null,
                          table.kind === 'synonym' ? words.synonym : null,
                          table.kind === 'foreign_table' ? words.foreign_table : null,
                          fill(words.columns, { count: String(table.columns.length) }),
                          table.comment,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </fieldset>
      <ErrorText error={error} />
      {tables.length > 0 ? (
        <Button type="submit" disabled={busy} className="justify-self-start">
          {words.save}
        </Button>
      ) : null}
    </form>
  );
}
