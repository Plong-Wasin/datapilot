import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { ErrorText, LoadFailure, Loading, Notice, Page, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { ApiError, call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { AllowedTables } from './allowed-tables';
import { listSources, type Place, sourceApi, syncOpen, type TestResult } from './api';
import { StatusText } from './controls';
import { exampleSql } from './example-sql';
import { QueryBox } from './query-box';
import { SyncHistory } from './sync-history';
import { TableChooser } from './table-chooser';
import { TestOutcome } from './test-result';
import { usePoll } from './use-poll';

export function SourceDetail(
  props: Place & {
    dataSourceId: string;
    manage: boolean;
    editLink: ReactNode;
    setupLink: ReactNode;
    /** What waits for a check among its definitions. */
    knowledge?: ReactNode;
    onDeleted: () => void;
    pollMs?: number;
  },
) {
  const { t } = useI18n();
  const words = t.dataSources.detail;
  const api = sourceApi(props, props.dataSourceId);
  const loaded = useLoad(`${props.dataSourceId}/${props.manage}`, async () => {
    const [list, tables, managed] = await Promise.all([
      listSources(props),
      call(api['allowed-tables'].get()),
      props.manage
        ? Promise.all([call(api.get()), call(api.schema.get()), call(api.syncs.get())])
        : undefined,
    ]);
    const source = list.find((each) => each.id === props.dataSourceId);
    if (!source) throw new ApiError(404, 'NOT_FOUND');
    return {
      source,
      tables,
      managed: managed && {
        details: managed[0],
        schema: managed[1] || null,
        syncs: managed[2],
      },
    };
  });
  const action = useAction();
  const [tested, setTested] = useState<TestResult>();
  const [choosing, setChoosing] = useState(false);
  const { data } = loaded;
  usePoll(syncOpen(data?.managed?.syncs[0]), loaded.reload, props.pollMs);

  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!data) return <Loading />;
  const { source, tables, managed } = data;
  const first = tables[0];
  const connection = managed ? (
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr] [&_dd]:break-all [&_dt]:text-muted-foreground">
      <dt>{words.server}</dt>
      <dd>
        {managed.details.host}:{managed.details.port}
      </dd>
      <dt>{words.database}</dt>
      <dd>{managed.details.database}</dd>
      <dt>{words.user}</dt>
      <dd>{managed.details.user}</dd>
      <dt>{words.tls}</dt>
      <dd>{t.dataSources.form.tlsModes[managed.details.tls]}</dd>
      <dt>{words.sharing}</dt>
      <dd>{t.dataSources.sharing[managed.details.modelSharing]}</dd>
    </dl>
  ) : null;

  return (
    <Page title={source.name}>
      <div className="grid gap-2">
        <p>
          {t.dataSources.types[source.type]} · <StatusText status={source.status} />
        </p>
        {source.sample ? <Notice>{t.dataSources.sample.madeUp}</Notice> : null}
      </div>
      {props.knowledge}

      {managed ? (
        <Section title={words.connection}>
          {source.sample ? (
            <details>
              <summary className="flex min-h-11 cursor-pointer items-center underline">
                {words.details}
              </summary>
              {connection}
            </details>
          ) : (
            connection
          )}
          {source.sample || managed.details.tls === 'verify' ? null : (
            <Notice>{t.dataSources.form.tlsWarning}</Notice>
          )}
          {tables.length === 0 ? (
            <Notice>
              <p>{words.finishHelp}</p>
              <div>{props.setupLink}</div>
            </Notice>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={action.busy}
              onClick={() => {
                setTested(undefined);
                void action.run(async () => {
                  setTested(await call(api.test.post()));
                  await loaded.reload();
                });
              }}
            >
              {words.test}
            </Button>
            <Button
              variant="outline"
              disabled={action.busy || syncOpen(managed.syncs[0])}
              onClick={() =>
                void action.run(async () => {
                  await call(api.syncs.post());
                  await loaded.reload();
                })
              }
            >
              {words.sync}
            </Button>
            {source.sample ? null : props.editLink}
            <Confirm
              label={words.delete}
              consequence={words.deleteConsequence}
              confirmLabel={fill(words.deleteConfirm, { name: source.name })}
              disabled={action.busy}
              onConfirm={() =>
                action.run(async () => {
                  await call(api.delete());
                  props.onDeleted();
                })
              }
            />
          </div>
          <ErrorText error={action.error} />
          {tested ? (
            <TestOutcome
              result={tested}
              type={source.type}
              database={managed.details.database}
              schemas={managed.schema?.tables.map((table) => table.schema)}
            />
          ) : null}
        </Section>
      ) : null}

      <Section title={t.dataSources.tables.allowedTitle}>
        {choosing && managed?.schema ? (
          <TableChooser
            organizationId={props.organizationId}
            workspaceId={props.workspaceId}
            dataSourceId={props.dataSourceId}
            schema={managed.schema}
            onSaved={() => {
              setChoosing(false);
              void loaded.reload();
            }}
          />
        ) : (
          <>
            <AllowedTables tables={tables} />
            {managed?.schema ? (
              <Button
                variant="outline"
                className="justify-self-start"
                onClick={() => setChoosing(true)}
              >
                {t.dataSources.tables.change}
              </Button>
            ) : null}
          </>
        )}
      </Section>

      <QueryBox
        organizationId={props.organizationId}
        workspaceId={props.workspaceId}
        dataSourceId={props.dataSourceId}
        example={first ? exampleSql(source.type, first) : undefined}
      />

      {managed ? <SyncHistory syncs={managed.syncs} schema={managed.schema} /> : null}
    </Page>
  );
}
