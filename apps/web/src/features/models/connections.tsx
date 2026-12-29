import { MODEL_PROVIDERS, type ModelProvider } from '@datapilot/contracts';
import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Field, Select } from '@/components/ui/field';
import { Empty, ErrorText, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { type Connection, connectionApi, organizationApi, saveChoice } from './api';
import { ModelField, type Suggestions } from './model-field';
import { ModelTest } from './model-test';

function ConnectionRow(props: {
  organizationId: string;
  connection: Connection;
  /** Where this connection is chosen, in words. */
  uses: string[];
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const words = t.models.connections;
  const { connection } = props;
  const { name } = connection;
  const api = connectionApi(props.organizationId, connection.id);
  const [replacing, setReplacing] = useState(false);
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
        <Confirm
          label={words.remove}
          name={fill(words.removeNamed, { name })}
          consequence={uses ? fill(words.removeUsed, { uses }) : words.removeUnused}
          confirmLabel={fill(words.removeConfirm, { name })}
          disabled={action.busy}
          onConfirm={() =>
            action.run(async () => {
              await call(api.delete());
              await props.onChanged();
            })
          }
        />
      </div>
      <ErrorText error={action.error} />
    </li>
  );
}

export function ConnectionList(props: {
  organizationId: string;
  connections: Connection[];
  usesOf: (connectionId: string) => string[];
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  if (props.connections.length === 0) return <Empty>{t.models.connections.none}</Empty>;
  return (
    <Rows>
      {props.connections.map((connection) => (
        <ConnectionRow
          key={connection.id}
          organizationId={props.organizationId}
          connection={connection}
          uses={props.usesOf(connection.id)}
          onChanged={props.onChanged}
        />
      ))}
    </Rows>
  );
}

/** After a connection is saved: test it with a model, and make that the default. */
function FirstModel(props: {
  organizationId: string;
  connection: { id: string; name: string; provider: ModelProvider };
  suggested: Suggestions;
  onChanged: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const words = t.models.add;
  const { id, name, provider } = props.connection;
  const [model, setModel] = useState(props.suggested[provider][0]?.model ?? '');
  const [used, setUsed] = useState<string>();
  const action = useAction();
  const scope = { organizationId: props.organizationId };
  const entry = { connection: { connectionId: id }, model: model.trim() };

  return (
    <div className="grid gap-3 rounded-md border border-primary p-3">
      <h3 className="font-semibold">{fill(words.next, { name })}</h3>
      <ModelField
        provider={provider}
        suggested={props.suggested}
        value={model}
        onChange={(next) => {
          setUsed(undefined);
          setModel(next);
        }}
      />
      <ModelTest scope={scope} entry={entry} />
      <div className="grid justify-items-start gap-2">
        <Button
          disabled={action.busy || !entry.model}
          onClick={() =>
            void action.run(async () => {
              await saveChoice(scope, undefined, [entry]);
              setUsed(entry.model);
              await props.onChanged();
            })
          }
        >
          {words.useDefault}
        </Button>
        <p className="text-sm text-muted-foreground">{words.useDefaultHelp}</p>
        {used ? <p role="status">{fill(words.used, { model: used })}</p> : null}
        <ErrorText error={action.error} />
      </div>
      <Button variant="ghost" className="justify-self-start" onClick={props.onClose}>
        {words.close}
      </Button>
    </div>
  );
}

export function AddConnection(props: {
  organizationId: string;
  suggested: Suggestions;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const words = t.models.add;
  const empty = { provider: 'anthropic' as ModelProvider, name: '', apiKey: '', baseUrl: '' };
  const [form, setForm] = useState(empty);
  const [missing, setMissing] = useState<string[]>([]);
  const [added, setAdded] = useState<{ id: string; name: string; provider: ModelProvider }>();
  const action = useAction();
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
      setAdded(created);
      await props.onChanged();
    });
  }

  return (
    <>
      <form onSubmit={submit} noValidate className="grid gap-3">
        <h3 className="font-semibold">{words.title}</h3>
        <Select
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
        <ErrorText error={action.error} />
        <Button type="submit" className="justify-self-start" disabled={action.busy}>
          {words.save}
        </Button>
      </form>
      {added ? (
        <FirstModel
          key={added.id}
          organizationId={props.organizationId}
          connection={added}
          suggested={props.suggested}
          onChanged={props.onChanged}
          onClose={() => setAdded(undefined)}
        />
      ) : null}
    </>
  );
}
