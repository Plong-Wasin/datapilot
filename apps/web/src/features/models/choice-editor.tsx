import { MODEL_TASKS, type ModelChoiceEntry, type ModelTask } from '@datapilot/contracts';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { type Access, accessValue, type Choice, type Scope, saveChoice } from './api';
import { ModelField, type Suggestions } from './model-field';
import { ModelTest } from './model-test';

type Line = { id: number; access: string; model: string };

type Editing = {
  scope: Scope;
  access: Access[];
  suggested: Suggestions;
  onSaved: () => Promise<unknown>;
};

const compared = (access: string, model: string) => [access, model.trim()];

/** The models of one task, in order: the first is used and the rest are fallbacks. */
function TaskChoice(props: Editing & { task?: ModelTask; entries: ModelChoiceEntry[] }) {
  const { t } = useI18n();
  const words = t.models.choice;
  const next = useRef(0);
  const read = () =>
    props.entries.map(({ connection, model }) => ({
      id: next.current++,
      access: accessValue(connection),
      model,
    }));
  const [lines, setLines] = useState<Line[]>(read);
  // The saved choice can change from outside, such as by a new connection's setup.
  const stored = JSON.stringify(props.entries);
  const [seen, setSeen] = useState(stored);
  if (stored !== seen) {
    setSeen(stored);
    setLines(read());
  }
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const status = useRef<HTMLSpanElement>(null);
  const title = t.models.tasks[props.task ?? 'default'];
  const incomplete = lines.some((line) => !line.model.trim());
  const first = props.access[0];
  const changed =
    JSON.stringify(lines.map((line) => compared(line.access, line.model))) !==
    JSON.stringify(
      props.entries.map(({ connection, model }) => compared(accessValue(connection), model)),
    );

  function change(update: (lines: Line[]) => Line[]) {
    setSaved(false);
    setLines(update);
  }
  const edit = (id: number, part: Partial<Line>) =>
    change((all) => all.map((line) => (line.id === id ? { ...line, ...part } : line)));
  const entry = (line: Line): ModelChoiceEntry | undefined => {
    const found = props.access.find((each) => each.value === line.access);
    return found && { connection: found.ref, model: line.model.trim() };
  };

  const remove = (line: Line) => (
    <Button
      variant="outline"
      aria-label={
        line.model.trim() ? fill(words.removeEntryNamed, { model: line.model.trim() }) : undefined
      }
      onClick={() => change((all) => all.filter((each) => each.id !== line.id))}
    >
      {words.removeEntry}
    </Button>
  );

  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="mb-2 font-semibold">{title}</legend>
      {lines.length === 0 ? <p className="text-muted-foreground">{words.none}</p> : null}
      {lines.map((line, position) => {
        const chosen = props.access.find((each) => each.value === line.access);
        const tested = entry(line);
        return (
          <div key={line.id} className="grid gap-2">
            {position > 0 ? (
              <p className="font-medium">{fill(words.fallback, { n: String(position) })}</p>
            ) : null}
            <div className="grid gap-2 sm:grid-cols-2">
              <Select
                label={words.access}
                value={line.access}
                onChange={(event) => edit(line.id, { access: event.target.value, model: '' })}
              >
                {props.access.map((each) => (
                  <option key={each.value} value={each.value}>
                    {each.label}
                  </option>
                ))}
              </Select>
              {chosen ? (
                <ModelField
                  provider={chosen.provider}
                  suggested={props.suggested}
                  value={line.model}
                  error={line.model.trim() ? undefined : words.incomplete}
                  onChange={(model) => edit(line.id, { model })}
                />
              ) : null}
            </div>
            {tested ? (
              <ModelTest scope={props.scope} entry={tested} beside={remove(line)} />
            ) : (
              <div className="justify-self-start">{remove(line)}</div>
            )}
          </div>
        );
      })}
      {lines.length > 0 ? (
        <p className="text-sm text-muted-foreground">{words.fallbackHelp}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {first && lines.length < 5 ? (
          <Button
            variant="outline"
            aria-label={fill(lines.length === 0 ? words.addModelNamed : words.addFallbackNamed, {
              task: title,
            })}
            onClick={() =>
              change((all) => [...all, { id: next.current++, access: first.value, model: '' }])
            }
          >
            {lines.length === 0 ? words.addModel : words.addFallback}
          </Button>
        ) : null}
        {changed ? (
          <Button
            disabled={action.busy || incomplete}
            aria-label={fill(words.saveNamed, { task: title })}
            onClick={() =>
              void action.run(async () => {
                const entries = lines.map(entry).filter((each) => each !== undefined);
                await saveChoice(props.scope, props.task, entries);
                await props.onSaved();
                // The button goes with the change: the focus goes to what it did.
                flushSync(() => setSaved(true));
                status.current?.focus();
              })
            }
          >
            {words.save}
          </Button>
        ) : null}
        {saved ? (
          <span ref={status} tabIndex={-1} role="status">
            {t.app.saved}
          </span>
        ) : null}
      </div>
      <ErrorText error={action.error} />
    </fieldset>
  );
}

/** One scope's choice: its default, and behind a fold the tasks with a model of their own. */
export function ChoiceEditor({
  choice,
  noAccess,
  ...editing
}: Editing & {
  choice: Choice;
  /** What to do when there is nothing to choose from, which depends on who reads it. */
  noAccess: string;
}) {
  const { t } = useI18n();
  const words = t.models.choice;
  if (editing.access.length === 0) {
    return <p className="text-muted-foreground">{noAccess}</p>;
  }
  const task = (name?: ModelTask) => {
    const entries = name ? choice.tasks[name] : choice.default;
    return <TaskChoice key={name ?? 'default'} {...editing} task={name} entries={entries ?? []} />;
  };
  return (
    <div className="grid gap-4">
      {task()}
      <details
        className="grid gap-4"
        open={MODEL_TASKS.some((name) => choice.tasks[name]?.length) || undefined}
      >
        <summary className="min-h-11 cursor-pointer py-2 font-medium">{words.perTask}</summary>
        <div className="grid gap-4 pt-2">{MODEL_TASKS.map(task)}</div>
      </details>
    </div>
  );
}
