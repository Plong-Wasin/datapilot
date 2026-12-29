import { modelSharing } from '@datapilot/contracts';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmBox } from '@/components/ui/confirm';
import { ErrorText, LoadFailure, Loading, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { useLoad } from '@/lib/use-load';
import { type Place, type SourceDetails, sourceApi } from './api';
import { type Connection, ConnectionFields, connectionRules } from './connection-fields';
import { Choice } from './controls';

type Props = Place & { dataSourceId: string; onSaved: () => void; cancelLink: ReactNode };

export function EditSource(props: Props) {
  const api = sourceApi(props, props.dataSourceId);
  const loaded = useLoad(props.dataSourceId, async () => {
    const [source, tables] = await Promise.all([
      call(api.get()),
      call(api['allowed-tables'].get()),
    ]);
    return { source, allowed: tables.length };
  });
  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading />;
  return <EditForm {...props} {...loaded.data} />;
}

function EditForm(props: Props & { source: SourceDetails; allowed: number }) {
  const { t } = useI18n();
  const words = t.dataSources;
  const { source } = props;
  const [sharing, setSharing] = useState(source.modelSharing);
  const { busy, errors, formError, submit } = useForm(connectionRules(true), {
    PASSWORD_REQUIRED: 'password',
  });
  // Saving another database clears the allowed tables: asked at Save, then sent again.
  const [asking, setAsking] = useState(false);
  const confirmed = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const save = useRef<HTMLButtonElement>(null);

  return (
    <Page title={fill(words.detail.editTitle, { name: source.name })} help={words.detail.editHelp}>
      <form
        ref={form}
        method="post"
        noValidate
        className="grid max-w-md gap-4"
        onSubmit={async (event) => {
          let held = false;
          // One yes answers one submission, whether or not it gets as far as sending.
          const agreed = confirmed.current;
          confirmed.current = false;
          const done = await submit(event, async (values) => {
            const { password, port, ...rest } = values as Connection;
            const moved =
              rest.host !== source.host ||
              Number(port) !== source.port ||
              rest.database !== source.database;
            if (moved && props.allowed > 0 && !agreed) {
              held = true;
              return;
            }
            await call(
              sourceApi(props, props.dataSourceId).patch({
                ...rest,
                port: Number(port),
                modelSharing: sharing,
                ...(password ? { password } : {}),
              }),
            );
          });
          // Only now is the form no longer busy, so that the question can be answered at once.
          if (held) setAsking(true);
          else if (done) props.onSaved();
        }}
      >
        <ConnectionFields
          savedPassword
          errors={errors}
          initial={{
            name: source.name,
            host: source.host,
            port: String(source.port),
            database: source.database,
            user: source.user,
            password: '',
            tls: source.tls,
            ca: source.ca ?? '',
          }}
        />
        <fieldset className="grid gap-2">
          <legend className="mb-2 font-medium">{words.sharing.legend}</legend>
          {modelSharing.options.map((each) => (
            <Choice
              key={each}
              name="modelSharing"
              title={words.sharing[each]}
              help={words.sharing[`${each}Help`]}
              checked={sharing === each}
              onChange={() => setSharing(each)}
            />
          ))}
        </fieldset>
        <ErrorText error={formError} />
        {asking ? (
          <ConfirmBox
            label={t.app.save}
            consequence={fill(words.detail.moveConsequence, {
              name: source.name,
              count: String(props.allowed),
            })}
            cancelLabel={t.app.cancel}
            confirmLabel={words.detail.moveConfirm}
            disabled={busy}
            onCancel={() => {
              setAsking(false);
              requestAnimationFrame(() => save.current?.focus());
            }}
            onConfirm={() => {
              confirmed.current = true;
              setAsking(false);
              // After the box is gone, so that a refusal can focus its field.
              requestAnimationFrame(() => form.current?.requestSubmit());
            }}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button ref={save} type="submit" disabled={busy}>
              {t.app.save}
            </Button>
            {props.cancelLink}
          </div>
        )}
      </form>
    </Page>
  );
}
