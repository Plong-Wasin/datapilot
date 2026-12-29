// The one form for every type of item. It asks in plain words, and hands back what to save.
import { type KnowledgeSave, knowledgeType } from '@datapilot/contracts';
import { type ReactNode, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { ApiError } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import type { Access, Place } from './api';
import { type Draft, isSource, type Problems, problemsOf } from './draft';
import { refusalText } from './refusal';
import { JoinPicker, TablePicker, useSourceList } from './tables';

export type Action = { label: string; save: KnowledgeSave };

function Text({
  label,
  hint,
  error,
  mono,
  ...props
}: {
  label: string;
  hint?: string;
  error?: string;
  mono?: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <textarea
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={hint || error ? `${id}-below` : undefined}
        spellCheck={!mono}
        className={`min-h-32 w-full min-w-0 rounded-md border border-input bg-surface px-3 py-2 aria-invalid:border-destructive ${mono ? 'font-mono text-sm' : ''}`}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <div id={`${id}-below`}>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {hint ? <p className="text-sm opacity-80">{hint}</p> : null}
      </div>
    </div>
  );
}

export function KnowledgeForm(props: {
  place: Place;
  access: Access;
  initial: Draft;
  /** A new item chooses its type and where it applies; afterwards both stay. */
  choose?: boolean;
  actions: Action[];
  help?: string;
  /** Stands between the fields and the buttons. */
  beforeActions?: ReactNode;
  send: (draft: Draft, save: KnowledgeSave) => Promise<void>;
  /** Leaving without saving. */
  onCancel?: () => void;
  /** What to show in place of a refusal that has an answer of its own. */
  refusal?: (error: ApiError, draft: Draft, save: KnowledgeSave, close: () => void) => ReactNode;
}) {
  const { t } = useI18n();
  const k = t.knowledge;
  const [draft, setDraft] = useState(props.initial);
  const change = (value: Partial<Draft>) => setDraft((before) => ({ ...before, ...value }));
  const [problems, setProblems] = useState<Problems>({});
  const [last, setLast] = useState<KnowledgeSave>('draft');
  const [dismissed, setDismissed] = useState<unknown>();
  const [sentSql, setSentSql] = useState('');
  const [unfolded, setUnfolded] = useState(
    () => !!props.initial.sql || props.initial.tables.length > 0,
  );
  const { busy, error, run } = useAction();
  const title = useRef<HTMLDivElement>(null);
  const sources = useSourceList(props.place);

  const source = isSource(draft.where);
  const organization = draft.where === 'organization';
  const withSql = draft.type === 'metric' || draft.type === 'query';
  const problem = (name: keyof Problems, required: string = t.fields.required) =>
    problems[name] === 'links' ? k.noLinks : problems[name] ? required : undefined;

  function submit(save: KnowledgeSave) {
    const found = problemsOf(draft);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setLast(save);
    setDismissed(undefined);
    setSentSql(draft.sql);
    void run(() => props.send(draft, save));
  }

  const close = () => {
    setDismissed(error);
    title.current?.querySelector('input')?.focus();
  };
  const answered =
    error instanceof ApiError && error !== dismissed
      ? props.refusal?.(error, draft, last, close)
      : undefined;
  // A refusal of the SQL stands under it, and goes when it is written again.
  const refused = error instanceof ApiError && error.code === 'SQL_REFUSED';
  const sqlRefused =
    refused && draft.sql === sentSql ? (refusalText(t, error) ?? t.errors.SQL_REFUSED) : undefined;
  const why = refused ? undefined : refusalText(t, error);

  const sqlField =
    withSql && source ? (
      <Text
        mono
        label={k.sql}
        hint={draft.type === 'metric' ? k.sqlHint : undefined}
        error={sqlRefused ?? problem('sql', k.sqlNeeded)}
        value={draft.sql}
        onChange={(sql) => change({ sql })}
      />
    ) : null;
  // A relationship has its pairs instead; what such an item already names stays in reach.
  const tables =
    !organization && sources.data && (draft.type !== 'relationship' || draft.tables.length > 0) ? (
      <TablePicker
        key={draft.where}
        place={props.place}
        dataSourceId={source ? draft.where : undefined}
        sources={sources.data}
        chosen={draft.tables}
        onChange={(tables) => change({ tables })}
      />
    ) : null;
  // What the type needs stays out; the rest is folded away until it is wanted.
  const sqlNeeded = draft.type === 'query';
  const tablesNeeded = draft.type === 'table';
  const foldedSql = sqlNeeded ? null : sqlField;
  const foldedTables = tablesNeeded ? null : tables;

  return (
    <form noValidate className="grid min-w-0 gap-5" onSubmit={(event) => event.preventDefault()}>
      {props.choose ? (
        <>
          {props.place.workspaceId ? (
            <Select
              label={k.where}
              hint={k.whereHelp}
              value={draft.where}
              onChange={(event) =>
                change({ where: event.target.value, tables: [], from: '', to: '' })
              }
            >
              <option value="workspace">{k.thisWorkspace}</option>
              {sources.data?.map((each) => (
                <option key={each.id} value={each.id}>
                  {fill(k.oneSource, { name: each.name })}
                </option>
              ))}
              {props.access.organization ? <option value="organization">{k.whole}</option> : null}
            </Select>
          ) : null}
          <Select
            label={k.type}
            hint={k.typeHelp[draft.type]}
            value={draft.type}
            onChange={(event) => change({ type: knowledgeType.parse(event.target.value) })}
          >
            {knowledgeType.options
              // What applies to the whole organization is text: no SQL and no tables to join.
              .filter((type) => !organization || (type !== 'query' && type !== 'relationship'))
              .map((type) => (
                <option key={type} value={type}>
                  {k.types[type]}
                </option>
              ))}
          </Select>
        </>
      ) : null}
      <div ref={title}>
        <Field
          label={k.name}
          hint={k.nameExample}
          error={problem('title')}
          maxLength={200}
          value={draft.title}
          onChange={(event) => change({ title: event.target.value })}
        />
      </div>
      <Text
        label={k.body}
        hint={k.bodyHint}
        error={problem('body')}
        value={draft.body}
        onChange={(body) => change({ body })}
      />
      {draft.type === 'metric' ? (
        <Field
          label={k.unit}
          hint={k.unitHint}
          maxLength={50}
          value={draft.unit}
          onChange={(event) => change({ unit: event.target.value })}
        />
      ) : null}
      {sqlNeeded ? sqlField : null}
      {withSql && !source && !organization ? (
        <p
          role={problems.sql ? 'alert' : undefined}
          className={problems.sql ? 'text-destructive' : 'text-muted-foreground'}
        >
          {k.sqlNeedsSource}
        </p>
      ) : null}
      {draft.type === 'relationship' && source ? (
        <>
          <JoinPicker
            key={draft.where}
            place={props.place}
            dataSourceId={draft.where}
            draft={draft}
            onChange={change}
          />
          {problems.join ? (
            <p role="alert" className="text-destructive">
              {k.joinNeeded}
            </p>
          ) : null}
        </>
      ) : null}
      {draft.type === 'relationship' && !source && !organization ? (
        <p
          role={problems.join ? 'alert' : undefined}
          className={problems.join ? 'text-destructive' : 'text-muted-foreground'}
        >
          {k.relationshipNeedsSource}
        </p>
      ) : null}
      {tablesNeeded ? tables : null}
      {foldedSql || foldedTables ? (
        <details
          open={unfolded || !!sqlRefused}
          onToggle={(event) => setUnfolded(event.currentTarget.open)}
        >
          <summary className="min-h-11 cursor-pointer py-2 font-medium">{k.more}</summary>
          <div className="grid min-w-0 gap-5 pt-2">
            {foldedSql}
            {foldedTables}
          </div>
        </details>
      ) : null}
      {props.beforeActions}
      {answered ?? (
        <div className="grid gap-1">
          {refused && withSql && source ? null : <ErrorText error={error} />}
          {why ? <p className="text-sm [overflow-wrap:anywhere]">{why}</p> : null}
        </div>
      )}
      <div className="grid gap-2">
        <div className="flex flex-wrap gap-2">
          {props.actions.map((action, index) => (
            <Button
              key={action.save}
              variant={index === 0 ? 'default' : 'outline'}
              disabled={busy}
              onClick={() => submit(action.save)}
            >
              {action.label}
            </Button>
          ))}
          {props.onCancel ? (
            <Button variant="ghost" onClick={props.onCancel}>
              {t.app.cancel}
            </Button>
          ) : null}
        </div>
        {props.help ? <p className="text-sm text-muted-foreground">{props.help}</p> : null}
      </div>
    </form>
  );
}
