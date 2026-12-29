// The routes' side of these screens: who is here, and where the links go.
import { Link, useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useWorkspace } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { sourceAccess } from './access';
import { SourceList } from './overview';
import { SampleOffer } from './sample';

export function useSources() {
  const { organization, workspace, contacts } = useWorkspace();
  return {
    place: { organizationId: organization.id, workspaceId: workspace.id },
    owners: contacts.filter((contact) => contact.role === 'owner'),
    ...sourceAccess(organization.role, workspace.role),
  };
}

export function SourceLink(props: {
  to: 'view' | 'setup' | 'edit';
  dataSourceId: string;
  children: ReactNode;
  variant?: 'default' | 'outline' | 'link';
}) {
  const { place } = useSources();
  const paths = {
    view: '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId',
    setup: '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/setup',
    edit: '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/edit',
  } as const;
  return (
    <Button asChild variant={props.variant ?? 'outline'}>
      <Link to={paths[props.to]} params={{ ...place, dataSourceId: props.dataSourceId }}>
        {props.children}
      </Link>
    </Button>
  );
}

/** The offer of the sample, opening what it connected. */
export function Sample() {
  const navigate = useNavigate();
  const { place } = useSources();
  return (
    <SampleOffer
      {...place}
      onOpened={(dataSourceId, ready) =>
        void navigate({
          // An unfinished one opens at its setup, which shows why and carries on.
          to: ready
            ? '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId'
            : '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/setup',
          params: { ...place, dataSourceId },
        })
      }
    />
  );
}

export function WorkspaceSources() {
  const { t } = useI18n();
  const { place, manage, query, owners } = useSources();
  return (
    <SourceList
      {...place}
      manage={manage}
      query={query}
      owners={owners}
      sample={<Sample />}
      connectLink={
        <Button asChild>
          <Link to="/o/$organizationId/w/$workspaceId/data-sources/new" params={place}>
            {t.dataSources.connect}
          </Link>
        </Button>
      }
      sourceLink={(dataSourceId, row) => (
        <Link
          to="/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId"
          params={{ ...place, dataSourceId }}
          className="flex min-h-14 items-center gap-3 px-1 py-2 hover:bg-muted"
        >
          {row}
        </Link>
      )}
    />
  );
}
