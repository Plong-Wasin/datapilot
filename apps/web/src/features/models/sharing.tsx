import type { ReactNode } from 'react';
import { ErrorText, Loading, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { ApiError } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { listSources } from '../data-sources/api';

export type SourceLink = (workspaceId: string, dataSourceId: string, label: string) => ReactNode;

/** What reaches a provider, and the way to each data source's model sharing choice. */
export function Sharing(props: {
  organizationId: string;
  workspaces: { id: string; name: string }[];
  sourceLink: SourceLink;
}) {
  const { t } = useI18n();
  const words = t.models.sharing;
  const loaded = useLoad(props.workspaces.map((each) => each.id).join(), () =>
    Promise.all(
      props.workspaces.map(async (workspace) => {
        try {
          const sources = await listSources({
            organizationId: props.organizationId,
            workspaceId: workspace.id,
          });
          return { workspace, sources };
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 403)) throw error;
          return { workspace, sources: undefined };
        }
      }),
    ),
  );
  const found = loaded.data;
  const links = found?.flatMap(({ workspace, sources }) =>
    (sources ?? []).map((source) => (
      <li key={source.id}>
        {props.sourceLink(
          workspace.id,
          source.id,
          props.workspaces.length > 1
            ? fill(words.sourceNamed, { workspace: workspace.name, source: source.name })
            : source.name,
        )}
      </li>
    )),
  );
  const closed = found?.some((each) => each.sources === undefined);

  return (
    <Section title={words.title}>
      <div className="grid max-w-prose gap-2">
        <p>{words.sent}</p>
        <p>{words.rows}</p>
        <p>{words.testSends}</p>
      </div>
      {loaded.error ? <ErrorText error={loaded.error} /> : null}
      {!loaded.error && !found ? <Loading /> : null}
      {links?.length ? (
        <>
          <p className="font-medium">{words.links}</p>
          <ul className="grid justify-items-start">{links}</ul>
        </>
      ) : null}
      {closed ? <p className="text-muted-foreground">{words.noAccess}</p> : null}
      {found && !closed && !links?.length ? (
        <p className="text-muted-foreground">{words.none}</p>
      ) : null}
    </Section>
  );
}
