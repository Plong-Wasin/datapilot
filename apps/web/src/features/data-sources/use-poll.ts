import { useEffect } from 'react';

/** Reloads while `active`, so that progress shows without anyone asking. */
export function usePoll(active: boolean, data: unknown, reload: () => unknown, ms = 1000) {
  // `data` changes with each reload, which arms the next one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(reload, ms);
    return () => clearTimeout(timer);
  }, [active, data, ms]);
}
