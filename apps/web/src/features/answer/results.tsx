// The rows behind an answer. A component names a result; the rows are fetched through the
// caller's loader, which goes to an endpoint that checks access again (ADR 0004).
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import type { Column, Value } from './format';
import { useMessages } from './messages';

export interface ResultData {
  columns: Column[];
  rows: Value[][];
  /** True when the row or byte cap stopped the query. */
  truncated: boolean;
  sql?: string;
}

export interface AnswerSources {
  loadResult: (resultId: string) => Promise<ResultData>;
  /** Asks the question again, when a result can no longer be read. */
  onRunAgain?: () => void;
  /** Told when a result turns out to be gone, so that nothing more is offered to do with it. */
  onExpired?: () => void;
  /** The zone that times with a zone are read in: the one the run counted in. UTC without it. */
  timeZone?: string;
  /** Titles of the knowledge items the run used. */
  knowledge?: ReadonlyMap<string, string>;
}

export type ResultState =
  | { status: 'loading' | 'expired' | 'forbidden' | 'failed' }
  | { status: 'ready'; data: ResultData };

/** The API answers 404 for a result that expired or lost its access, and 403 for a lost role. */
function failure(error: unknown): ResultState {
  if (error instanceof ApiError && error.status === 404) return { status: 'expired' };
  if (error instanceof ApiError && error.status === 403) return { status: 'forbidden' };
  return { status: 'failed' };
}

interface Store {
  sources: AnswerSources;
  cache: Map<string, Promise<ResultData>>;
  /** Says that a result has expired: the answer says it once, for all of them. */
  expire: () => void;
}

const Context = createContext<Store | null>(null);
const TimeZone = createContext('UTC');

export const useAnswerTimeZone = () => useContext(TimeZone);

export function ResultsProvider({
  sources,
  children,
}: {
  sources: AnswerSources;
  children: ReactNode;
}) {
  // One fetch for each result, however many components name it.
  const cache = useRef(new Map<string, Promise<ResultData>>()).current;
  const t = useMessages();
  const [expired, setExpired] = useState(false);
  const expire = useRef(() => {
    setExpired(true);
    sources.onExpired?.();
  }).current;
  return (
    <Context value={{ sources, cache, expire }}>
      {expired ? (
        <div
          role="alert"
          className="mb-6 grid justify-items-start gap-3 rounded-md border border-dashed border-input p-4"
        >
          <p>{t.expired}</p>
          {sources.onRunAgain ? (
            <Button variant="outline" onClick={() => sources.onRunAgain?.()}>
              {t.askAgain}
            </Button>
          ) : null}
        </div>
      ) : null}
      <TimeZone value={sources.timeZone ?? 'UTC'}>{children}</TimeZone>
    </Context>
  );
}

export function useSources() {
  const store = useContext(Context);
  if (!store) throw new Error('No ResultsProvider');
  return store;
}

export function useResult(resultId: string) {
  const { sources, cache, expire } = useSources();
  const [turn, setTurn] = useState(0);
  const [state, setState] = useState<ResultState & { key?: string }>({ status: 'loading' });
  const key = `${resultId}#${turn}`;
  const load = useRef(sources.loadResult);
  load.current = sources.loadResult;

  useEffect(() => {
    let live = true;
    let pending = cache.get(key);
    if (!pending) {
      pending = load.current(resultId);
      cache.set(key, pending);
    }
    pending.then(
      (data) => live && setState({ key, status: 'ready', data }),
      (error) => {
        if (!live) return;
        const failed = failure(error);
        setState({ key, ...failed });
        if (failed.status === 'expired') expire();
      },
    );
    return () => {
      live = false;
    };
  }, [key, resultId, cache, expire]);

  const current: ResultState = state.key === key ? state : { status: 'loading' };
  return { state: current, retry: () => setTurn((value) => value + 1) };
}

/** A block of fixed least height, so that what arrives later does not move the page much. */
export function Waiting({ label }: { label: string }) {
  return (
    <div role="status" className="grid min-h-24 content-center rounded-md bg-muted px-4">
      <span className="text-muted-foreground">{label}</span>
    </div>
  );
}

/** Shows `children` once every named result is readable, and says why when one is not. */
export function WithResults({
  ids,
  children,
}: {
  ids: string[];
  children: (results: ResultData[]) => ReactNode;
}) {
  const [first, ...rest] = ids;
  if (first === undefined) return children([]);
  return (
    <WithResult id={first}>
      {(data) => <WithResults ids={rest}>{(others) => children([data, ...others])}</WithResults>}
    </WithResult>
  );
}

export function WithResult({
  id,
  children,
}: {
  id: string;
  children: (data: ResultData) => ReactNode;
}) {
  const t = useMessages();
  const { state, retry } = useResult(id);
  if (state.status === 'loading') return <Waiting label={t.loading} />;
  if (state.status === 'ready') return children(state.data);
  if (state.status === 'expired') return null;
  return (
    <div
      role="alert"
      className="grid justify-items-start gap-3 rounded-md border border-dashed border-input p-4"
    >
      <p>{t[state.status]}</p>
      {state.status === 'failed' ? (
        <Button variant="outline" onClick={retry}>
          {t.retry}
        </Button>
      ) : null}
    </div>
  );
}
