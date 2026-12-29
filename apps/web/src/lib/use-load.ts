import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';

/** A failure that may well be gone on the next try: no connection, or the server's own. */
const passing = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status >= 500);

export type Loaded<T> = {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => Promise<void>;
};

/**
 * Loads on mount and whenever `key` changes. A reload keeps the old data on screen meanwhile, and
 * through one passing failure.
 */
export function useLoad<T>(key: string, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string; data?: T; error?: unknown; missed?: boolean }>({
    key: '',
  });
  const latest = useRef(load);
  latest.current = load;
  const turn = useRef(0);

  const run = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const data = await latest.current();
      if (mine === turn.current) setState({ key, data });
    } catch (error) {
      if (mine !== turn.current) return;
      setState((shown) =>
        shown.key === key && shown.data !== undefined && !shown.missed && passing(error)
          ? { ...shown, missed: true }
          : { key, error },
      );
    }
  }, [key]);

  useEffect(() => {
    void run();
  }, [run]);

  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: !current,
    reload: run,
  };
}
