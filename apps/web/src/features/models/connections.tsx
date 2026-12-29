import { MODEL_PROVIDERS, type ModelProvider } from '@datapilot/contracts';
import { CircleCheck } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm, ConfirmBox } from '@/components/ui/confirm';
import { Field, Select } from '@/components/ui/field';
import { Empty, ErrorText, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import {
  type Connection,
  connectionApi,
  organizationApi,
  saveChoice,
  type TestOutcome,
} from './api';
import { KeyLink } from './key-link';
import { ModelField, type Suggestions } from './model-field';
import { ModelTest } from './model-test';

/** Why a connection in use cannot be removed. There is nothing to confirm, only to close. */
function InUse({ label, name, reason }: { label: string; name: string; reason: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const id = useId();

  useEffect(() => {
    if (open) closer.current?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);

  if (!open) {
    return (
      <Button
        ref={opener}
        variant="ghost"
        className="text-destructive"
        aria-label={name}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would announce these as form fields.
    <div
      role="group"
      aria-label={name}
      aria-describedby={id}
      className="grid basis-full justify-items-start gap-3 rounded-md border border-input p-3"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false);
      }}
    >
      <p id={id} className="[overflow-wrap:anywhere]">
        {reason}
      </p>
      <Button ref={closer} variant="outline" onClick={() => setOpen(false)}>
        {t.models.connections.close}
      </Button>
    </div>
  );
}

function ConnectionRow(props: {
  organizationId: string;
  connection: Connection;
  /** Where this connection is chosen, in words. */
  uses: string[];
  replacing: boolean;
  onReplacing: (replacing: boolean) => void;
  onReplaced: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const words = t.models.connections;
  const { connection } = props;
  const { name } = connection;
  const api = connectionApi(props.organizationId, connection.id);
  const { replacing, onReplacing: setReplacing } = props;
  const [key, setKey] = useState('');
  const action = useAction();
  const uses = props.uses.join('; ');

  const keyText = connection.keyUnreadable
    ? words.keyUnreadable
    : connection.keyTail
      ? fill(words.keyTail, { tail: `····${connection.keyTail}` })
      : connection.hasKey
        ? words.keyShort
        : words.keyNone;

  async function replace(event: FormEvent) {
    event.preventDefault();
    const done = await action.run(async () => {
      await call(api.patch({ apiKey: key.trim() }));
      await props.onChanged();
    });
    if (done) {
      setReplacing(false);
      setKey('');
      props.onReplaced();
    }
  }

  return (
    <li className="grid gap-2 py-3">
      <div className="min-w-0">
        <p className="font-semibold break-words">{name}</p>
        <p className="text-muted-foreground break-words">
          {t.models.providers[connection.provider]}
          {connection.baseUrl ? ` · ${connection.baseUrl}` : ''}
        </p>
        <p className={connection.keyUnreadable ? 'text-destructive' : undefined}>{keyText}</p>
        <p className="text-muted-foreground">
          {uses ? fill(words.usedBy, { uses }) : words.unused}
        </p>
      </div>
      {replacing ? (
        <form onSubmit={replace} className="grid gap-3 rounded-md border border-input p-3">
          <p>{uses ? fill(words.replaceUsed, { uses }) : words.replaceUnused}</p>
          <Field
            label={words.newKey}
            type="password"
            autoComplete="off"
            required
            autoFocus
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
          <KeyLink provider={connection.provider} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setReplacing(false)}>
              {t.app.cancel}
            </Button>
            <Button type="submit" disabled={action.busy || !key.trim()}>
              {words.saveKey}
            </Button>
          </div>
        </form>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {replacing ? null : (
          <Button
            variant="outline"
            aria-label={fill(words.replaceNamed, { name })}
            onClick={() => setReplacing(true)}
          >
            {words.replace}
          </Button>
        )}
        {uses ? (
          <InUse
            label={words.remove}
            name={fill(words.removeNamed, { name })}
            reason={fill(words.removeUsed, { uses })}
          />
        ) : (
          <Confirm
            label={words.remove}
            name={fill(words.removeNamed, { name })}
            consequence={words.removeUnused}
            confirmLabel={fill(words.removeConfirm, { name })}
            disabled={action.busy}
            onConfirm={() =>
              action.run(async () => {
                await call(api.delete());
                await props.onChanged();
              })
            }
          />
        )}
      </div>
      <ErrorText error={action.error} />
    </li>
  );
}

/** The saved connections, and the way to add one. */
export function Connections(props: {
  organizationId: string;
  connections: Connection[];
  suggested: Suggestions;
  usesOf: (connectionId: string) => string[];
  onChanged: () => Promise<unknown>;
  askLink?: ReactNode;
}) {
  const { t } = useI18n();
  const [replacing, setReplacing] = useState<string>();
  // Counts saved keys, so that a test made with an earlier key is forgotten.
  const [keys, setKeys] = useState(0);
  return (
    <>
      {props.connections.length === 0 ? (
        <Empty>{t.models.connections.none}</Empty>
      ) : (
        <Rows>
          {props.connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              organizationId={props.organizationId}
              connection={connection}
              uses={props.usesOf(connection.id)}
              replacing={replacing === connection.id}
              onReplacing={(open) => setReplacing(open ? connection.id : undefined)}
              onReplaced={() => setKeys((count) => count + 1)}
              onChanged={props.onChanged}
            />
          ))}
        </Rows>
      )}
      <AddConnection
        organizationId={props.organizationId}
        suggested={props.suggested}
        none={props.connections.length === 0}
        keys={keys}
        onReplaceKey={setReplacing}
        onChanged={props.onChanged}
        askLink={props.askLink}
      />
    </>
  );
}

/** After a connection is saved: test it with a model, and make that the default. */
function FirstModel(props: {
  organizationId: string;
  connection: { id: string; name: string; provider: ModelProvider };
  suggested: Suggestions;
  onChanged: () => Promise<unknown>;
  /** Changes when a key is saved. */
  keys: number;
  onReplaceKey: () => void;
  onClose: () => void;
  /** The way to ask a question, when there is a workspace to ask in. */
  askLink?: ReactNode;
}) {
  const { t } = useI18n();
  const words = t.models.add;
  const { id, name, provider } = props.connection;
  const box = useRef<HTMLDivElement>(null);
  const [tested, setTested] = useState<{ model: string; keys: number; outcome: TestOutcome }>();
  useEffect(() => box.current?.focus(), []);
  const [model, setModel] = useState(props.suggested[provider][0]?.model ?? '');
  const [used, setUsed] = useState<string>();
  const action = useAction();
  const [asking, setAsking] = useState(false);
  const use = useRef<HTMLButtonElement>(null);
  const success = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (used) success.current?.focus();
  }, [used]);
  const scope = { organizationId: props.organizationId };
  const entry = { connection: { connectionId: id }, model: model.trim() };
  // Only what was tested as it now stands.
  const outcome =
    tested?.model === entry.model && tested.keys === props.keys ? tested.outcome : undefined;

  const makeDefault = () =>
    void action.run(async () => {
      await saveChoice(scope, undefined, [entry]);
      await props.onChanged();
      setUsed(entry.model);
    });
  const failed = outcome && !outcome.ok ? outcome : undefined;

  if (used) {
    return (
      <div
        ref={success}
        tabIndex={-1}
        className="grid justify-items-start gap-3 rounded-md border border-primary p-3"
      >
        <p role="status" className="flex gap-2 font-semibold break-words">
          <CircleCheck aria-hidden className="mt-1 size-5 shrink-0 text-primary" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {fill(words.used, { model: used })}
          </span>
        </p>
        {props.askLink}
        <Button variant="outline" onClick={props.onClose}>
          {words.close}
        </Button>
      </div>
    );
  }

  return (
    <div ref={box} tabIndex={-1} className="grid gap-3 rounded-md border border-primary p-3">
      <h3 className="font-semibold">{fill(words.next, { name })}</h3>
      <ModelField
        provider={provider}
        suggested={props.suggested}
        value={model}
        onChange={(next) => {
          setAsking(false);
          setModel(next);
        }}
      />
      <ModelTest
        key={props.keys}
        scope={scope}
        entry={entry}
        onTested={(of, answer) => setTested({ model: of.model, keys: props.keys, outcome: answer })}
      />
      {outcome && !outcome.ok && outcome.code === 'auth_failed' ? (
        <Button className="justify-self-start" onClick={props.onReplaceKey}>
          {words.replaceKey}
        </Button>
      ) : null}
      <div className="grid justify-items-start gap-2">
        {asking && failed ? (
          <ConfirmBox
            label={words.useDefault}
            consequence={fill(words.useFailed, {
              model: entry.model,
              reason: t.models.test.reasons[failed.code],
            })}
            cancelLabel={t.app.cancel}
            confirmLabel={words.useAnyway}
            disabled={action.busy}
            onCancel={() => {
              setAsking(false);
              requestAnimationFrame(() => use.current?.focus());
            }}
            onConfirm={() => {
              setAsking(false);
              makeDefault();
            }}
          />
        ) : (
          <Button
            ref={use}
            variant={outcome?.ok ? 'default' : 'outline'}
            disabled={action.busy || !entry.model}
            onClick={() => (failed ? setAsking(true) : makeDefault())}
          >
            {words.useDefault}
          </Button>
        )}
        <p className="text-sm text-muted-foreground">{words.useDefaultHelp}</p>
        <ErrorText error={action.error} />
      </div>
      <Button variant="ghost" className="justify-self-start" onClick={props.onClose}>
        {words.close}
      </Button>
    </div>
  );
}

function AddConnection(props: {
  organizationId: string;
  suggested: Suggestions;
  /** With no connection yet, the form is open. */
  none: boolean;
  keys: number;
  onReplaceKey: (connectionId: string) => void;
  onChanged: () => Promise<unknown>;
  askLink?: ReactNode;
}) {
  const { t } = useI18n();
  const words = t.models.add;
  const empty = { provider: 'anthropic' as ModelProvider, name: '', apiKey: '', baseUrl: '' };
  const [form, setForm] = useState(empty);
  const [missing, setMissing] = useState<string[]>([]);
  const [added, setAdded] = useState<{ id: string; name: string; provider: ModelProvider }>();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const showing = !added && (props.none || open);
  useEffect(() => {
    if (showing || added || !returning.current) return;
    returning.current = false;
    opener.current?.focus();
  }, [showing, added]);
  const close = () => {
    returning.current = true;
    setOpen(false);
    setAdded(undefined);
    setForm(empty);
    setMissing([]);
  };
  const local = form.provider === 'ollama';
  const set = (part: Partial<typeof form>) => setForm({ ...form, ...part });
  const problem = (field: string) => (missing.includes(field) ? t.fields.required : undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const needed = ['name', local ? 'baseUrl' : 'apiKey'] as const;
    const blank = needed.filter((field) => !form[field as keyof typeof form].trim());
    setMissing(blank);
    if (blank.length > 0) return;
    await action.run(async () => {
      const created = await call(
        organizationApi(props.organizationId)['provider-connections'].post({
          provider: form.provider,
          name: form.name.trim(),
          apiKey: form.apiKey.trim() || undefined,
          baseUrl: local ? form.baseUrl.trim() : undefined,
        }),
      );
      setForm(empty);
      setOpen(false);
      setAdded(created);
      await props.onChanged();
    });
  }

  if (added) {
    return (
      <FirstModel
        key={added.id}
        organizationId={props.organizationId}
        connection={added}
        suggested={props.suggested}
        keys={props.keys}
        onReplaceKey={() => props.onReplaceKey(added.id)}
        onChanged={props.onChanged}
        onClose={close}
        askLink={props.askLink}
      />
    );
  }
  if (!showing) {
    return (
      <Button
        ref={opener}
        variant="outline"
        className="justify-self-start"
        onClick={() => setOpen(true)}
      >
        {words.title}
      </Button>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="grid gap-3">
      <h3 className="font-semibold">{words.title}</h3>
      <Select
        autoFocus={open}
        label={words.provider}
        value={form.provider}
        onChange={(event) =>
          set({ provider: event.target.value as ModelProvider, apiKey: '', baseUrl: '' })
        }
      >
        {MODEL_PROVIDERS.map((provider) => (
          <option key={provider} value={provider}>
            {t.models.providers[provider]}
          </option>
        ))}
      </Select>
      <Field
        label={words.name}
        hint={words.nameHint}
        error={problem('name')}
        maxLength={100}
        value={form.name}
        onChange={(event) => set({ name: event.target.value })}
      />
      {local ? (
        <Field
          label={words.address}
          hint={words.addressHint}
          error={problem('baseUrl')}
          type="url"
          value={form.baseUrl}
          onChange={(event) => set({ baseUrl: event.target.value })}
        />
      ) : null}
      <Field
        label={words.key}
        hint={local ? words.keyOptional : words.keyHint}
        error={problem('apiKey')}
        type="password"
        autoComplete="off"
        value={form.apiKey}
        onChange={(event) => set({ apiKey: event.target.value })}
      />
      <KeyLink provider={form.provider} />
      <ErrorText error={action.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={action.busy}>
          {words.save}
        </Button>
        {props.none ? null : (
          <Button variant="outline" onClick={close}>
            {t.app.cancel}
          </Button>
        )}
      </div>
    </form>
  );
}
