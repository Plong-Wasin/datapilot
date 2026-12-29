import { ArrowUp, Square } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';

export function Composer(props: {
  /** A reply to a question the analyst asked. */
  reply?: boolean;
  /** Rejects when the question was not taken: the text then stays. */
  onSend: (question: string) => Promise<void>;
  /** While an answer is being made: sending waits and this stops it. */
  onStop?: () => Promise<void>;
  /** A question put back to be changed. A new object each time it is asked for. */
  draft?: { text: string };
}) {
  const { t } = useI18n();
  const words = t.conversations;
  const [text, setText] = useState('');
  const sending = useAction();
  const stopping = useAction();
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const busy = sending.busy || props.onStop !== undefined;

  // The question back waits for an answer, so the cursor goes to it.
  useEffect(() => {
    if (props.reply) field.current?.focus({ preventScroll: true });
  }, [props.reply]);

  useEffect(() => {
    if (!props.draft) return;
    setText(props.draft.text);
    field.current?.focus();
  }, [props.draft]);

  async function send() {
    const question = text.trim();
    if (!question || busy) return;
    await sending.run(async () => {
      await props.onSend(question);
      setText('');
    });
  }

  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label htmlFor={id} className="font-medium">
        {props.reply ? words.reply : words.question}
      </label>
      <div className="flex items-end gap-2">
        <textarea
          ref={field}
          id={id}
          rows={2}
          maxLength={8000}
          value={text}
          placeholder={props.reply ? words.replyPlaceholder : words.placeholder}
          aria-describedby={`${id}-keys`}
          className="max-h-48 min-h-11 w-full min-w-0 resize-y rounded-md border border-input bg-surface px-3 py-2 text-base [field-sizing:content] placeholder:text-muted-foreground"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Enter also ends the composing of a Thai or other input method.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        {props.onStop ? (
          <Button
            variant="outline"
            disabled={stopping.busy}
            onClick={() => void stopping.run(() => props.onStop?.() ?? Promise.resolve())}
          >
            <Square aria-hidden />
            {words.stop}
          </Button>
        ) : (
          <Button type="submit" disabled={busy || !text.trim()}>
            <ArrowUp aria-hidden />
            {words.send}
          </Button>
        )}
      </div>
      <p id={`${id}-keys`} className="hidden text-sm text-muted-foreground md:block">
        {words.keys}
      </p>
      <ErrorText error={sending.error ?? stopping.error} />
    </form>
  );
}
