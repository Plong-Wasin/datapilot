// What members said about answers, beside the review queue, for whoever may approve.
import { useTimeZone } from '@/components/shell/organization-context';
import { LoadFailure, Loading, Rows, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import type { Place } from './api';
import type { Nav } from './nav';

const listFeedback = ({ organizationId, workspaceId = '' }: Place) =>
  call(
    client.api
      .organizations({ organizationId })
      .workspaces({ workspaceId })
      ['answer-feedback'].get(),
  );

type Entry = Awaited<ReturnType<typeof listFeedback>>[number];

/** Who said what, and the question they sent with it. */
function Said({ entry }: { entry: Entry }) {
  const { t, language } = useI18n();
  const words = t.knowledge.feedback;
  const timeZone = useTimeZone();
  const day = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone }).format(
    new Date(entry.updatedAt),
  );
  return (
    <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
      <p className="font-semibold">
        {entry.reason ? t.conversations.feedback.reasons[entry.reason] : null}
      </p>
      <p className="text-sm text-muted-foreground">
        {fill(words.by, { name: entry.memberName ?? t.knowledge.someone, date: day })}
      </p>
      {entry.question ? <p>{fill(words.question, { question: entry.question })}</p> : null}
      {entry.note ? <p className="whitespace-pre-wrap">{entry.note}</p> : null}
    </div>
  );
}

export function FeedbackList({ place, nav }: { place: Place; nav: Nav }) {
  const words = useI18n().t.knowledge.feedback;
  const loaded = useLoad(`answer-feedback/${place.workspaceId}`, () => listFeedback(place));
  const wrong = loaded.data?.filter((entry) => entry.verdict === 'wrong');
  const right = (loaded.data?.length ?? 0) - (wrong?.length ?? 0);
  return (
    <Section title={words.title}>
      {loaded.error ? (
        <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />
      ) : !wrong ? (
        <Loading />
      ) : (
        <>
          <p className="text-muted-foreground">
            {fill(words.rightCount, { count: String(right) })}
          </p>
          {wrong.length === 0 ? (
            <p className="text-muted-foreground">{words.none}</p>
          ) : (
            <Rows>
              {wrong.map((entry) => (
                <li key={entry.id} className="grid min-w-0 justify-items-start gap-2 py-3">
                  <Said entry={entry} />
                  {nav.link({ screen: 'new', place, feedbackId: entry.id }, words.write, 'outline')}
                </li>
              ))}
            </Rows>
          )}
        </>
      )}
    </Section>
  );
}

/** Shown while writing a definition that a piece of feedback asked for. */
export function FeedbackContext({ place, feedbackId }: { place: Place; feedbackId: string }) {
  const words = useI18n().t.knowledge.feedback;
  const loaded = useLoad(`answer-feedback/${feedbackId}`, () => listFeedback(place));
  const entry = loaded.data?.find((each) => each.id === feedbackId);
  if (!entry) return null;
  return (
    <aside aria-label={words.context} className="grid gap-2 rounded-md bg-muted p-4">
      <h2 className="font-semibold">{words.context}</h2>
      <Said entry={entry} />
    </aside>
  );
}
