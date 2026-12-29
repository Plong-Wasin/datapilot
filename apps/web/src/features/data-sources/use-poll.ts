import { useEffect, useRef } from 'react';

/** Reloads while `active`, so that progress shows without anyone asking. */
export function usePoll(active: boolean, reload: () => Promise<void>, ms = 1000) {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    if (!active) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    // The next turn starts when this one has answered, whatever it answered.
    const turn = async () => {
      await latest.current();
      if (!over) timer = setTimeout(turn, ms);
    };
    timer = setTimeout(turn, ms);
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [active, ms]);
}
