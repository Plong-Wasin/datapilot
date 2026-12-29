// One question and what came of it: the steps while it runs, then the answer, the question back,
// the reason it failed, or that it was stopped.
import { Check, CircleAlert, LoaderCircle, RotateCcw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorText, Notice } from '@/components/ui/states';
import { Answer } from '@/features/answer/answer';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { listRunQueries, loadResult, type Place, type Run, type RunQuery } from './api';
import type { Progress, Step } from './use-run-events';

export type Who = { name: string; email: string };

/** Where the reader sets up the model, if they can, and otherwise whom to ask. */
export type ModelHelp = { href?: string; contacts: Who[] };

export const names = (people: Who[]) =>
  people.map((person) => `${person.name} (${person.email})`).join(', ');

/** The model codes that have one reason and one next step between them. */
const GROUPS: Record<string, string> = {
  model_overloaded: 'model_unavailable',
  model_timeout: 'model_unavailable',
  model_provider_error: 'model_unavailable',
  model_unreachable: 'model_unavailable',
  model_failed: 'model_unavailable',
  model_aborted: 'model_unavailable',
  model_auth_failed: 'model_setup',
  model_model_not_found: 'model_setup',
  model_address_refused: 'model_setup',
  model_bad_request: 'model_setup',
};

export function Failure({ code, models }: { code: string; models: ModelHelp }) {
  const { t } = useI18n();
  const words = t.conversations.failure as Record<string, string>;
  const grouped = GROUPS[code] ?? code;
  const known = words[`${grouped}Next`] ? grouped : 'unknown';
  const aboutModel = known === 'no_model' || known === 'model_setup';
  return (
    <div role="alert" className="grid gap-2 rounded-md border border-destructive p-4">
      <p className="flex gap-2 font-medium">
        <CircleAlert aria-hidden className="mt-1 size-5 shrink-0 text-destructive" />
        {words.title}
      </p>
      <p>{words[known]}</p>
      <p>{words[`${known}Next`]}</p>
      {aboutModel && models.href ? (
        <Button asChild variant="outline" className="justify-self-start">
          <a href={models.href}>{t.conversations.setup.setModel}</a>
        </Button>
      ) : null}
      {aboutModel && !models.href && models.contacts.length > 0 ? (
        <p className="text-muted-foreground [overflow-wrap:anywhere]">
          {fill(t.conversations.failure.contacts, { names: names(models.contacts) })}
        </p>
      ) : null}
    </div>
  );
}

function StepLine({ step }: { step: Step }) {
  const { t } = useI18n();
  const words = t.conversations.steps as Record<string, string>;
  const text = words[step.name] ?? t.conversations.steps.other;
  const Icon =
    step.state === 'running' ? LoaderCircle : step.state === 'done' ? Check : TriangleAlert;
  return (
    <li className="flex gap-2">
      <Icon
        aria-hidden
        className={`mt-1 size-4 shrink-0 ${step.state === 'running' ? 'animate-spin' : ''}`}
      />
      <span>
        {step.state === 'failed' ? fill(t.conversations.steps.failed, { step: text }) : text}
      </span>
    </li>
  );
}

function Running({ progress, connected }: { progress: Progress; connected: boolean }) {
  const { t } = useI18n();
  const words = t.conversations.steps;
  const busy = progress.steps.some((step) => step.state === 'running');
  return (
    <div className="grid gap-2 text-muted-foreground">
      {connected ? null : (
        <Notice>
          <p role="status">{t.conversations.reconnecting}</p>
        </Notice>
      )}
      {progress.restarted ? <p>{words.again}</p> : null}
      <ul aria-label={words.title} aria-live="polite" className="grid gap-1">
        {progress.steps.map((step) => (
          <StepLine key={step.toolCallId} step={step} />
        ))}
      </ul>
      {busy ? null : (
        <p role="status" className="flex gap-2">
          <LoaderCircle aria-hidden className="mt-1 size-4 shrink-0 animate-spin" />
          {progress.started ? words.thinking : words.waiting}
        </p>
      )}
    </div>
  );
}

function MadeUp() {
  const { t } = useI18n();
  return (
    <p className="justify-self-start rounded-md bg-notice px-2 py-1 text-sm text-notice-foreground">
      {t.conversations.madeUp}
    </p>
  );
}

function Details({ run, queries }: { run: Run; queries: RunQuery[] }) {
  const { t, language } = useI18n();
  const words = t.conversations.details;
  const ran = queries.filter((query) => query.outcome === 'succeeded');
  const sources = [
    ...new Map(ran.map((query) => [query.dataSource.id, query.dataSource])).values(),
  ];
  const tables = [
    ...new Set(ran.flatMap((query) => query.tables.map((each) => `${each.schema}.${each.name}`))),
  ];
  const time = new Intl.DateTimeFormat(language === 'th' ? 'th-TH' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date(run.createdAt));
  const term = 'font-medium';
  return (
    <details className="rounded-md border border-border">
      <summary className="min-h-11 cursor-pointer content-center px-3 text-primary">
        {words.title}
      </summary>
      <dl className="grid min-w-0 gap-1 border-t border-border p-3 [overflow-wrap:anywhere]">
        <dt className={term}>{words.dataSource}</dt>
        <dd className="mb-2">
          {sources.length === 0
            ? words.none
            : sources.map((source) => (
                <span key={source.id} className="flex flex-wrap items-center gap-2">
                  {source.name}
                  {source.sample ? <MadeUp /> : null}
                </span>
              ))}
        </dd>
        {tables.length > 0 ? (
          <>
            <dt className={term}>{words.tables}</dt>
            <dd className="mb-2">{tables.join(', ')}</dd>
          </>
        ) : null}
        <dt className={term}>{words.filters}</dt>
        <dd className="mb-2">
          <p>{words.filtersHelp}</p>
          <p>{fill(words.asked, { time })}</p>
        </dd>
        {queries.length > 0 ? (
          <>
            <dt className={term}>{words.sql}</dt>
            <dd className="mb-2 grid min-w-0 gap-2">
              {queries.map((query) => (
                <div key={query.executionId} className="grid min-w-0 gap-1">
                  {query.outcome === 'refused' ? <p>{words.refused}</p> : null}
                  {query.outcome === 'failed' ? <p>{words.failed}</p> : null}
                  <pre
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs the keyboard.
                    tabIndex={0}
                    className="overflow-x-auto rounded-md bg-muted p-3 text-sm"
                  >
                    <code>{query.sql}</code>
                  </pre>
                </div>
              ))}
            </dd>
          </>
        ) : null}
        {run.model ? (
          <>
            <dt className={term}>{words.model}</dt>
            <dd>{`${run.provider} / ${run.model}`}</dd>
          </>
        ) : null}
      </dl>
    </details>
  );
}

function Completed({
  run,
  place,
  onAskAgain,
}: {
  run: Run;
  place: Place;
  onAskAgain?: () => void;
}) {
  const { t } = useI18n();
  const loaded = useLoad(run.id, () => listRunQueries(place, run.id));
  const queries = loaded.data ?? [];
  return (
    <div className="grid min-w-0 gap-4">
      {run.askedBack ? <p className="text-muted-foreground">{t.conversations.asks}</p> : null}
      {queries.some((query) => query.outcome === 'succeeded' && query.dataSource.sample) ? (
        <MadeUp />
      ) : null}
      <Answer
        program={run.answer}
        text=""
        resultIds={queries.flatMap((query) => (query.resultId ? [query.resultId] : []))}
        loadResult={(resultId) => loadResult(place, resultId)}
        onRunAgain={onAskAgain}
      />
      <ErrorText error={loaded.error} />
      {!run.askedBack && loaded.data ? <Details run={run} queries={queries} /> : null}
    </div>
  );
}

export function RunView(props: {
  place: Place;
  run: Run;
  models: ModelHelp;
  progress: Progress;
  connected: boolean;
  /** Only where asking the same question again makes sense: the latest run, once ended. */
  onAskAgain?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { run, place, onAskAgain } = props;
  const again = useAction();
  const askAgain = onAskAgain ? () => void again.run(onAskAgain) : undefined;
  return (
    <li className="grid min-w-0 gap-4">
      <div className="max-w-[85%] justify-self-end rounded-md bg-muted px-4 py-2">
        <h2 className="sr-only">{t.conversations.you}</h2>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{run.question}</p>
      </div>
      <section aria-label={t.conversations.answerLabel} className="grid min-w-0 gap-3">
        {run.status === 'queued' || run.status === 'running' ? (
          <Running progress={props.progress} connected={props.connected} />
        ) : null}
        {run.status === 'completed' ? (
          <Completed run={run} place={place} onAskAgain={askAgain} />
        ) : null}
        {run.status === 'failed' ? (
          <Failure code={run.error?.code ?? 'unknown'} models={props.models} />
        ) : null}
        {run.status === 'cancelled' ? (
          <p className="text-muted-foreground">{t.conversations.stopped}</p>
        ) : null}
        {askAgain && (run.status === 'failed' || run.status === 'cancelled') ? (
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={again.busy}
            onClick={askAgain}
          >
            <RotateCcw aria-hidden />
            {t.conversations.askAgain}
          </Button>
        ) : null}
        <ErrorText error={again.error} />
      </section>
    </li>
  );
}
