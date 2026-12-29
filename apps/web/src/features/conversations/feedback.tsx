// “Was this right?” under an answer. “Wrong” asks why, then a note if wanted, then sends.
import type { AnswerFeedbackInput, FeedbackReason } from '@datapilot/contracts';
import { feedbackReason } from '@datapilot/contracts';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { conversationsApi, type Place } from './api';

export function Feedback({
  place,
  runId,
  onWrongDefinition,
  whenRight,
}: {
  place: Place;
  runId: string;
  onWrongDefinition: () => void;
  /** What a right answer can be followed by. */
  whenRight?: ReactNode;
}) {
  const { t } = useI18n();
  const words = t.conversations.feedback;
  const api = conversationsApi(place).runs({ runId }).feedback;
  const loaded = useLoad(`feedback/${runId}`, () => call(api.get()));
  const { busy, error, run } = useAction();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState<FeedbackReason>();
  const id = useId();
  const said = loaded.data?.feedback;

  const say = (input: AnswerFeedbackInput) =>
    run(async () => {
      await call(api.put(input));
      await loaded.reload();
      setAsking(false);
      if (input.verdict === 'wrong' && input.reason === 'definition') onWrongDefinition();
    });
  const send = () =>
    reason && void say({ verdict: 'wrong', reason, note: note.trim() || undefined });

  return (
    <fieldset aria-labelledby={id} className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <p id={id} className="font-medium">
          {words.question}
        </p>
        <div className="flex gap-2">
          <Button
            variant={said?.verdict === 'right' ? 'default' : 'outline'}
            aria-pressed={said?.verdict === 'right'}
            disabled={busy || !loaded.data}
            onClick={() => void say({ verdict: 'right' })}
          >
            <ThumbsUp aria-hidden />
            {words.right}
          </Button>
          <Button
            variant={said?.verdict === 'wrong' ? 'default' : 'outline'}
            aria-pressed={said?.verdict === 'wrong'}
            aria-expanded={asking}
            disabled={busy || !loaded.data}
            onClick={() => {
              setNote(said?.note ?? '');
              setReason(said?.reason ?? undefined);
              setAsking(!asking);
            }}
          >
            <ThumbsDown aria-hidden />
            {words.wrong}
          </Button>
        </div>
      </div>
      {asking ? (
        <div className="grid min-w-0 gap-3 rounded-md border border-border p-4">
          <p className="font-medium">{words.why}</p>
          <div className="flex flex-wrap gap-2">
            {feedbackReason.options.map((each) => (
              <Button
                key={each}
                variant={reason === each ? 'default' : 'outline'}
                aria-pressed={reason === each}
                disabled={busy}
                onClick={() => setReason(each)}
              >
                {words.reasons[each]}
              </Button>
            ))}
          </div>
          <label className="grid gap-1 font-medium">
            {words.note}
            <textarea
              maxLength={2000}
              className="min-h-20 w-full min-w-0 rounded-md border border-input bg-surface px-3 py-2 font-normal"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <p className="max-w-prose text-sm">{words.shared}</p>
          <Button className="justify-self-start" disabled={busy || !reason} onClick={send}>
            {words.send}
          </Button>
        </div>
      ) : null}
      <ErrorText error={error ?? loaded.error} />
      {said && !asking ? (
        <p role="status" className="text-sm text-muted-foreground">
          {said.reason ? `${fill(words.said, { reason: words.reasons[said.reason] })} ` : ''}
          {words.saved}
        </p>
      ) : null}
      {said?.verdict === 'right' && !asking ? whenRight : null}
    </fieldset>
  );
}
