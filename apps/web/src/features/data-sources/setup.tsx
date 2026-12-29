import { LoaderCircle } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { ApiError, call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { type Place, sourceApi, syncOpen, type TestResult } from './api';
import { Failure, Steps } from './controls';
import { Reason } from './reason';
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
  // The server took this sync; the reload that shows it may have failed.
  const [taken, setTaken] = useState<string>();
  const coming =
    taken !== undefined && data !== undefined && !data.syncs.some((sync) => sync.id === taken);

  /** What was asked for last, to ask for it again when it was refused. */
  const last = useRef(() => {});
  const attempt = (work: () => Promise<void>) => {
    last.current = () => void action.run(work);
    return action.run(work);
  };
  const test = () =>
    attempt(async () => {
      tested.current = await call(api.test.post());
      // What follows a test may be asked for again, though it was refused before.
      started.current = false;
      await loaded.reload();
    });
  const sync = () =>
    attempt(async () => {
      try {
        setTaken((await call(api.syncs.post())).id);
      } catch (error) {
        // Someone else's is on its way: that one is watched.
        if (!(error instanceof ApiError && error.code === 'SYNC_IN_PROGRESS')) throw error;
      }
      await loaded.reload();
    });

  // Once per visit and per step: a refusal stays on screen with its own button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `test` is new on every render.
  useEffect(() => {
    if (untested && !tested.current) void test();
  }, [untested]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sync` is new on every render.
  useEffect(() => {
    if (!needsSync || action.busy || started.current) return;
    started.current = true;
    void sync();
  }, [needsSync, action.busy]);
  // Neither refused nor under way here: someone else's sync, which the last reload did not show.
  const elsewhere = needsSync && !action.busy && !action.error;
  usePoll(running || coming || elsewhere, loaded.reload, props.pollMs);

  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!data) return <Loading />;
  const { source, schema } = data;
  const schemas = schema?.tables.map((table) => table.schema);
  // The sample's connection is the server's own: there is nothing for a person to edit.
  const editLink = source.sample ? null : props.editLink;

  let body: ReactNode;
  if (untested) {
    body = <p role="status">{words.testing}</p>;
  } else if (source.status === 'failed') {
    body = (
      <Failure title={t.dataSources.result.failed}>
        <Reason code={source.testCode} />
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={action.busy} onClick={() => void test()}>
            {words.testAgain}
          </Button>
          {editLink}
        </div>
      </Failure>
    );
  } else if (needsSync && !coming && action.error) {
    // The refusal and its button stand above.
    body = null;
  } else if (running || coming || needsSync) {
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
        <Reason code={latest?.errorCode ?? null} message={latest?.errorMessage} />
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={action.busy} onClick={() => void sync()}>
            {words.retrySync}
          </Button>
          {editLink}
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
            <TestOutcome
              result={tested.current}
              type={source.type}
              database={source.database}
              schemas={schemas}
            />
          ) : (
            // After a reload only the status is kept, not what the test found.
            <Failure title={t.dataSources.result.writable}>
              <ReadOnlyHelp type={source.type} database={source.database} schemas={schemas} />
            </Failure>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={action.busy} onClick={() => void test()}>
              {words.testAgain}
            </Button>
            {editLink}
          </div>
        </div>
      ) : null}
      <ErrorText error={action.error} />
      {action.error ? (
        <Button variant="outline" className="justify-self-start" onClick={() => last.current()}>
          {t.app.retry}
        </Button>
      ) : null}
      {body}
    </Page>
  );
}
