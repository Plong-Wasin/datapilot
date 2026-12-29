import type { StoredRunEvent } from '@datapilot/contracts';
import { useEffect, useRef, useState } from 'react';
import type { Place } from './api';
import { followEvents } from './follow';

export type Step = { toolCallId: string; name: string; state: 'running' | 'done' | 'failed' };

export type Progress = { started: boolean; restarted: boolean; steps: Step[] };

export const NO_PROGRESS: Progress = { started: false, restarted: false, steps: [] };

/** `over` once no more events will come. */
type Followed = { progress: Progress; connected: boolean; over: boolean };

const NOT_FOLLOWED: Followed = { progress: NO_PROGRESS, connected: true, over: false };

/** A new attempt replaces what an earlier one showed. */
export function progress(before: Progress, { attempt, event }: StoredRunEvent): Progress {
  switch (event.type) {
    case 'attempt.started':
      return { started: true, restarted: attempt > 1, steps: [] };
    case 'tool.started':
      return {
        ...before,
        steps: [
          ...before.steps,
          { toolCallId: event.toolCallId, name: event.name, state: 'running' },
        ],
      };
    case 'tool.finished':
      return {
        ...before,
        steps: before.steps.map((step) =>
          step.toolCallId === event.toolCallId
            ? { ...step, state: event.ok ? 'done' : 'failed' }
            : step,
        ),
      };
    default:
      return before;
  }
}

/** The progress of the active run. `onEnd` is called once it can be read as ended. */
export function useRunEvents(place: Place, runId: string | undefined, onEnd: () => void) {
  const [state, setState] = useState<Followed & { runId?: string }>(NOT_FOLLOWED);
  const ended = useRef(onEnd);
  ended.current = onEnd;
  const { organizationId, workspaceId } = place;

  useEffect(() => {
    if (!runId) return;
    const stop = new AbortController();
    setState({ runId, ...NOT_FOLLOWED });
    followEvents({ organizationId, workspaceId }, runId, {
      signal: stop.signal,
      onEvent: (stored) =>
        setState((now) => ({ ...now, progress: progress(now.progress, stored) })),
      onConnection: (connected) => setState((now) => ({ ...now, connected })),
    })
      // Access was refused: reading the conversation again says why.
      .catch(() => {})
      .then(() => {
        if (stop.signal.aborted) return;
        ended.current();
        setState((now) => ({ ...now, over: true }));
      });
    return () => stop.abort();
  }, [organizationId, workspaceId, runId]);

  return state.runId === runId ? state : NOT_FOLLOWED;
}
