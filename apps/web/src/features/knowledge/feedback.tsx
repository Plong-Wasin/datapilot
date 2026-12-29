// What members said about answers, beside the review queue, for whoever may approve.
import { useTimeZone } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading, Rows, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import type { Access, Place } from './api';
import type { Nav } from './nav';
import { Fold } from './parts';

const feedbackApi = ({ organizationId, workspaceId = '' }: Place) =>
  client.api.organizations({ organizationId }).workspaces({ workspaceId })['answer-feedback'];

const listFeedback = (place: Place) => call(feedbackApi(place).get());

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

export function FeedbackList({ place, access, nav }: { place: Place; access: Access; nav: Nav }) {
  const { t, language } = useI18n();
  const words = t.knowledge.feedback;
  const timeZone = useTimeZone();
  const { busy, error, run } = useAction();
  const loaded = useLoad(`answer-feedback/${place.workspaceId}`, () => listFeedback(place));
  const wrong = loaded.data?.filter((entry) => entry.verdict === 'wrong');
  const open = wrong?.filter((entry) => !entry.closedAt) ?? [];
  const closed = wrong?.filter((entry) => entry.closedAt) ?? [];
  const right = (loaded.data?.length ?? 0) - (wrong?.length ?? 0);

  const done = (feedbackId: string) =>
    run(async () => {
      await call(feedbackApi(place)({ feedbackId }).done.post());
      await loaded.reload();
    });
  /** An item of the organization is corrected by whoever may write there. */
  const correct = (feedbackId: string, each: Entry['definitions'][number]) => {
    if (each.workspaceId ? !access.write : !access.organization) return null;
    const at = each.workspaceId ? place : { organizationId: place.organizationId };
    return (
      <span key={each.itemId} className="min-w-0 [overflow-wrap:anywhere]">
        {nav.link(
          {
            screen: 'edit',
            place: at,
            itemId: each.itemId,
            feedbackId,
            within: each.workspaceId ? undefined : place.workspaceId,
          },
          fill(words.correct, { name: each.title }),
          'outline',
        )}
      </span>
    );
  };
  const closedOn = (at: string) =>
    new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone }).format(new Date(at));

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
          <ErrorText error={error} />
          {open.length === 0 ? (
            <p className="text-muted-foreground">
              {wrong.length === 0 ? words.none : words.noneOpen}
            </p>
          ) : (
            <Rows>
              {open.map((entry) => (
                <li key={entry.id} className="grid min-w-0 justify-items-start gap-2 py-3">
                  <Said entry={entry} />
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {entry.definitions.map((each) => correct(entry.id, each))}
                    {nav.link(
                      { screen: 'new', place, feedbackId: entry.id },
                      words.write,
                      'outline',
                    )}
                    <Button variant="ghost" disabled={busy} onClick={() => void done(entry.id)}>
                      {words.done}
                    </Button>
                  </div>
                </li>
              ))}
            </Rows>
          )}
          {closed.length > 0 ? (
            <Fold title={fill(words.closed, { count: String(closed.length) })}>
              <Rows>
                {closed.map((entry) => (
                  <li key={entry.id} className="grid min-w-0 gap-2 py-3">
                    <Said entry={entry} />
                    <p className="text-sm text-muted-foreground">
                      {fill(words.closedBy, {
                        name: entry.closedByName ?? t.knowledge.someone,
                        date: closedOn(entry.closedAt as string),
                      })}
                    </p>
                  </li>
                ))}
              </Rows>
            </Fold>
          ) : null}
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
