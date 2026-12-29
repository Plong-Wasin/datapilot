import { LoaderCircle } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { type Place, sourceApi, syncOpen, type TestResult } from './api';
import { Failure, Steps } from './controls';
import { reasonText } from './reasons';
import { TableChooser } from './table-chooser';
import { ReadOnlyHelp, TestOutcome } from './test-result';
import { usePoll } from './use-poll';

/**
 * Test, sync, choose tables. Every step is read from what the server holds, so a reload in the
 * middle carries on where it was.
 */
export function SetupSource(
  props: Place & {
    dataSourceId: string;
    onSaved: (count: number) => void;
    editLink: ReactNode;
    pollMs?: number;
  },
) {
  const { t } = useI18n();
  const words = t.dataSources.setup;
  const api = sourceApi(props, props.dataSourceId);
  const loaded = useLoad(props.dataSourceId, async () => {
    const [source, schema, syncs] = await Promise.all([
      call(api.get()),
      // Empty until the first sync has stored a snapshot.
      call(api.schema.get()),
      call(api.syncs.get()),
    ]);
    return { source, schema: schema || null, syncs };
  });
  const action = useAction();
  const tested = useRef<TestResult>(undefined);
  const started = useRef(false);
  const { data } = loaded;
  const latest = data?.syncs[0];
  const running = syncOpen(latest);
  const untested = data?.source.status === 'untested';
  // A snapshot is cleared when the database changes, though older syncs stay listed.
  const needsSync =
    data !== undefined &&
    !untested &&
    data.source.status !== 'failed' &&
    !data.schema &&
    !running &&
    latest?.status !== 'failed';

  const test = () =>
    action.run(async () => {
      tested.current = await call(api.test.post());
      await loaded.reload();
    });
  const sync = () =>
    action.run(async () => {
      await call(api.syncs.post());
      await loaded.reload();
    });

  // Once per visit and per step: a refusal stays on screen with its own button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `test` is new on every render.
  useEffect(() => {
    if (untested && !tested.current) void test();
  }, [untested]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sync` is new on every render.
  useEffect(() => {
    if (!needsSync || started.current) return;
    started.current = true;
    void sync();
  }, [needsSync]);
  usePoll(running, data, loaded.reload, props.pollMs);

  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!data) return <Loading />;
  const { source, schema } = data;

  let body: ReactNode;
  if (untested) {
    body = <p role="status">{words.testing}</p>;
  } else if (source.status === 'failed') {
    body = (
      <Failure title={t.dataSources.result.failed}>
        <p>{reasonText(t, source.testCode)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={action.busy} onClick={() => void test()}>
            {words.testAgain}
          </Button>
          {props.editLink}
        </div>
      </Failure>
    );
  } else if (running || (!schema && latest?.status !== 'failed')) {
    body = (
      <div role="status" className="grid gap-1">
        <p className="flex items-center gap-2 font-medium">
          <LoaderCircle aria-hidden className="size-5 animate-spin" />
          {words.syncing}
        </p>
        <p className="text-muted-foreground">{words.syncingHelp}</p>
      </div>
    );
  } else if (!schema) {
    body = (
      <Failure title={words.syncFailed}>
        <p>{reasonText(t, latest?.errorCode ?? null, latest?.errorMessage)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={action.busy} onClick={() => void sync()}>
            {words.retrySync}
          </Button>
          {props.editLink}
        </div>
      </Failure>
    );
  } else {
    body = (
      <TableChooser
        organizationId={props.organizationId}
        workspaceId={props.workspaceId}
        dataSourceId={props.dataSourceId}
        schema={schema}
        onSaved={props.onSaved}
      />
    );
  }

  return (
    <Page title={fill(words.title, { name: source.name })}>
      <Steps current={4} />
      {source.status === 'write_capable' ? (
        <div className="grid gap-3">
          {tested.current?.ok && tested.current.canWrite ? (
            <TestOutcome result={tested.current} type={source.type} database={source.database} />
          ) : (
            // After a reload only the status is kept, not what the test found.
            <Failure title={t.dataSources.result.writable}>
              <ReadOnlyHelp type={source.type} database={source.database} />
            </Failure>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={action.busy} onClick={() => void test()}>
              {words.testAgain}
            </Button>
            {props.editLink}
          </div>
        </div>
      ) : null}
      <ErrorText error={action.error} />
      {action.error ? (
        <Button
          variant="outline"
          className="justify-self-start"
          onClick={() => void (untested ? test() : needsSync ? sync() : loaded.reload())}
        >
          {t.app.retry}
        </Button>
      ) : null}
      {body}
    </Page>
  );
}
