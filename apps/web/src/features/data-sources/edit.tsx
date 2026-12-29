import { modelSharing } from '@datapilot/contracts';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { useLoad } from '@/lib/use-load';
import { type Place, type SourceDetails, sourceApi } from './api';
import { type Connection, ConnectionFields, connectionRules } from './connection-fields';
import { Choice } from './controls';

export function EditSource(props: Place & { dataSourceId: string; onSaved: () => void }) {
  const api = sourceApi(props, props.dataSourceId);
  const loaded = useLoad(props.dataSourceId, () => call(api.get()));
  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading />;
  return <EditForm {...props} source={loaded.data} />;
}

function EditForm(
  props: Place & { dataSourceId: string; onSaved: () => void; source: SourceDetails },
) {
  const { t } = useI18n();
  const words = t.dataSources;
  const { source } = props;
  const [sharing, setSharing] = useState(source.modelSharing);
  const { busy, errors, formError, submit } = useForm(connectionRules(true), {
    PASSWORD_REQUIRED: 'password',
  });

  return (
    <Page title={fill(words.detail.editTitle, { name: source.name })} help={words.detail.editHelp}>
      <form
        method="post"
        noValidate
        className="grid max-w-md gap-4"
        onSubmit={async (event) => {
          const done = await submit(event, async (values) => {
            const { password, port, ...rest } = values as Connection;
            await call(
              sourceApi(props, props.dataSourceId).patch({
                ...rest,
                port: Number(port),
                modelSharing: sharing,
                ...(password ? { password } : {}),
              }),
            );
          });
          if (done) props.onSaved();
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
        <Button type="submit" disabled={busy}>
          {t.app.save}
        </Button>
      </form>
    </Page>
  );
}
