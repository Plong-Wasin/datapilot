import type { ReactNode } from 'react';
import { Empty, LoadFailure, Loading, Rows, Section } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';
import { listSources, type Place } from './api';
import { StatusText } from './controls';

/**
 * The workspace's data sources. With none, an admin is led to connect one and everyone else is
 * told who can.
 */
export function SourceList(
  props: Place & {
    manage: boolean;
    query: boolean;
    /** Organization owners, who can connect as well as workspace admins. */
    owners: { name: string; email: string }[];
    connectLink: ReactNode;
    /** The offer of the sample database, shown while there is no data source. */
    sample?: ReactNode;
    sourceLink: (id: string, name: string) => ReactNode;
  },
) {
  const { t } = useI18n();
  const words = t.dataSources;
  const loaded = useLoad(`${props.workspaceId}/${props.query}`, async () =>
    props.query ? listSources(props) : [],
  );
  if (!props.query) {
    return (
      <Section title={words.title}>
        <p className="text-muted-foreground">{words.viewerNote}</p>
      </Section>
    );
  }
  let body: ReactNode;
  if (loaded.error) body = <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  else if (!loaded.data) body = <Loading />;
  else if (loaded.data.length === 0) {
    body = props.manage ? (
      <Empty
        action={
          <>
            {props.connectLink}
            {props.sample}
          </>
        }
      >
        {words.emptyManage}
      </Empty>
    ) : (
      <Empty>
        {words.emptyOther}
        {props.owners.length > 0 ? (
          <>
            {' '}
            {words.askOwners}{' '}
            <span className="[overflow-wrap:anywhere]">
              {props.owners.map((owner) => `${owner.name} (${owner.email})`).join(', ')}
            </span>
          </>
        ) : null}
      </Empty>
    );
  } else {
    body = (
      <>
        <Rows>
          {loaded.data.map((source) => (
            <li key={source.id} className="flex flex-wrap items-center gap-x-3 py-2">
              {props.sourceLink(source.id, source.name)}
              <span className="text-muted-foreground">{words.types[source.type]}</span>
              <StatusText status={source.status} />
            </li>
          ))}
        </Rows>
        {props.manage ? <div>{props.connectLink}</div> : null}
      </>
    );
  }
  return (
    <Section title={words.title}>
      <p className="max-w-prose text-muted-foreground">{words.help}</p>
      {body}
    </Section>
  );
}
