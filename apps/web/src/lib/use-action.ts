import { useState } from 'react';

/** One change sent to the API: busy while it runs, and the refusal when there is one. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);

  async function run(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(failure);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Drops a refusal that no longer says anything about what is on screen. */
  const clear = () => setError(undefined);

  return { busy, error, run, clear };
}
