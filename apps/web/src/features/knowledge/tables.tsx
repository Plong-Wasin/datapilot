// Choosing tables and columns of a data source: what something is about, and how two join.
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/field';
import { ErrorText, Loading } from '@/components/ui/states';
import { listSources, type SourceSummary, sourceApi } from '@/features/data-sources/api';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import type { Place } from './api';
import { type Draft, key, named, type Pair, type Reference } from './draft';

export function useSourceList(place: Place) {
  const { workspaceId } = place;
  return useLoad(`sources/${workspaceId}`, async () =>
    workspaceId ? await listSources({ ...place, workspaceId }) : [],
  );
}

function useTables(place: Place, dataSourceId: string) {
  const { workspaceId } = place;
  return useLoad(`tables/${dataSourceId}`, async () =>
    workspaceId && dataSourceId
      ? await call(sourceApi({ ...place, workspaceId }, dataSourceId)['allowed-tables'].get())
      : [],
  );
}

type Tables = NonNullable<ReturnType<typeof useTables>['data']>;
const columnsOf = (tables: Tables, value: string) =>
  tables.find((each) => key(each.schema, each.name) === value)?.columns ?? [];

function TableOptions({ tables }: { tables: Tables }) {
  const t = useI18n().t.knowledge;
  return (
    <>
      <option value="">{t.choose}</option>
      {tables.map((each) => (
        <option key={key(each.schema, each.name)} value={key(each.schema, each.name)}>
          {each.schema}.{each.name}
        </option>
      ))}
    </>
  );
}

export function TablePicker(props: {
  place: Place;
  /** Set when the item belongs to one data source. */
  dataSourceId?: string;
  sources: SourceSummary[];
  chosen: Reference[];
  onChange: (chosen: Reference[]) => void;
}) {
  const t = useI18n().t.knowledge;
  const [picked, setPicked] = useState('');
  const [table, setTable] = useState('');
  const [column, setColumn] = useState('');
  const dataSourceId = props.dataSourceId ?? (picked || (props.sources[0]?.id ?? ''));
  const tables = useTables(props.place, dataSourceId);
  const sourceName = (id: string) => props.sources.find((each) => each.id === id)?.name ?? '';
  const label = (each: Reference) =>
    [each.schema, each.table, each.column].filter(Boolean).join('.') +
    (props.dataSourceId ? '' : ` (${sourceName(each.dataSourceId)})`);

  function add() {
    const [schema, name] = named(table);
    const found = { dataSourceId, schema, table: name, ...(column && { column }) };
    if (!props.chosen.some((each) => label(each) === label(found))) {
      props.onChange([...props.chosen, found]);
    }
    setTable('');
    setColumn('');
  }

  if (!props.dataSourceId && props.sources.length === 0) return null;
  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="font-medium">{t.tables}</legend>
      <p className="max-w-prose text-sm text-muted-foreground">{t.tablesHint}</p>
      {props.chosen.length > 0 ? (
        <ul className="grid gap-1">
          {props.chosen.map((each) => (
            <li
              key={`${each.dataSourceId}/${label(each)}`}
              className="flex items-center gap-2 rounded-md bg-muted pl-3"
            >
              <span className="min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere]">
                {label(each)}
              </span>
              <Button
                variant="ghost"
                className="px-0"
                aria-label={fill(t.removeTable, { name: label(each) })}
                onClick={() => props.onChange(props.chosen.filter((other) => other !== each))}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {tables.error ? <ErrorText error={tables.error} /> : null}
      {tables.loading ? <Loading /> : null}
      {tables.data && tables.data.length === 0 ? (
        <p className="text-muted-foreground">{t.noTables}</p>
      ) : null}
      <div className="grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] md:items-end">
        {props.dataSourceId ? null : (
          <Select
            label={t.source}
            value={dataSourceId}
            onChange={(event) => {
              setPicked(event.target.value);
              setTable('');
              setColumn('');
            }}
          >
            {props.sources.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </Select>
        )}
        <Select
          label={t.table}
          value={table}
          onChange={(event) => {
            setTable(event.target.value);
            setColumn('');
          }}
        >
          <TableOptions tables={tables.data ?? []} />
        </Select>
        <Select label={t.column} value={column} onChange={(event) => setColumn(event.target.value)}>
          <option value="">{t.wholeTable}</option>
          {columnsOf(tables.data ?? [], table).map((each) => (
            <option key={each.name} value={each.name}>
              {each.name}
            </option>
          ))}
        </Select>
        <Button variant="outline" disabled={!table} onClick={add}>
          <Plus aria-hidden />
          {t.addTable}
        </Button>
      </div>
    </fieldset>
  );
}

export function JoinPicker(props: {
  place: Place;
  dataSourceId: string;
  draft: Pick<Draft, 'from' | 'to' | 'pairs'>;
  onChange: (change: Partial<Draft>) => void;
}) {
  const t = useI18n().t.knowledge;
  const tables = useTables(props.place, props.dataSourceId);
  const { pairs } = props.draft;
  const sides = [
    ['from', t.joinFrom],
    ['to', t.joinTo],
  ] as const;
  const setPair = (index: number, change: Partial<Pair>) =>
    props.onChange({
      pairs: pairs.map((pair, at) => (at === index ? { ...pair, ...change } : pair)),
    });

  return (
    <div className="grid min-w-0 gap-3">
      {tables.error ? <ErrorText error={tables.error} /> : null}
      <div className="grid gap-3 md:grid-cols-2">
        {sides.map(([side, label]) => (
          <Select
            key={side}
            label={fill(t.joinTable, { side: label })}
            value={props.draft[side]}
            onChange={(event) =>
              props.onChange({
                [side]: event.target.value,
                pairs: pairs.map((pair) => ({ ...pair, [side]: '' })),
              })
            }
          >
            <TableOptions tables={tables.data ?? []} />
          </Select>
        ))}
      </div>
      {pairs.map((pair, index) => (
        // Pairs have no identity but their place.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above.
        <div key={index} className="flex items-end gap-2">
          <div className="grid min-w-0 flex-1 gap-3 md:grid-cols-2">
            {sides.map(([side, label]) => (
              <Select
                key={side}
                label={fill(t.joinColumn, { side: label, number: String(index + 1) })}
                value={pair[side]}
                onChange={(event) => setPair(index, { [side]: event.target.value })}
              >
                <option value="">{t.choose}</option>
                {columnsOf(tables.data ?? [], props.draft[side]).map((each) => (
                  <option key={each.name} value={each.name}>
                    {each.name}
                  </option>
                ))}
              </Select>
            ))}
          </div>
          {pairs.length > 1 ? (
            <Button
              variant="ghost"
              className="px-0"
              aria-label={fill(t.removePair, { number: String(index + 1) })}
              onClick={() => props.onChange({ pairs: pairs.filter((_, at) => at !== index) })}
            >
              <X aria-hidden />
            </Button>
          ) : null}
        </div>
      ))}
      <Button
        variant="outline"
        className="justify-self-start"
        onClick={() => props.onChange({ pairs: [...pairs, { from: '', to: '' }] })}
      >
        <Plus aria-hidden />
        {t.addPair}
      </Button>
    </div>
  );
}
