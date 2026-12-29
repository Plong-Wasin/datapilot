// The routes' side of these screens: who is here, and where the links go.
import { Link, useNavigate } from '@tanstack/react-router';
import { useOrganization } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { knowledgeAccess, type Place } from './api';
import { Discovery } from './discovery';
import { KnowledgeEdit, KnowledgeNew } from './editor';
import { KnowledgeItem } from './item';
import { KnowledgeList } from './list';
import type { Nav, Target } from './nav';
import { ReviewQueue } from './review';
import { SourceCheck } from './waiting';

const WORKSPACE = '/o/$organizationId/w/$workspaceId/knowledge';
const ORGANIZATION = '/o/$organizationId/knowledge';

function destination(target: Target) {
  const { screen, place, itemId = '', versionId, feedbackId, within, check } = target;
  if (screen === 'models') {
    return { to: '/o/$organizationId/w/$workspaceId/models', params: place } as never;
  }
  if (screen === 'tables') {
    return {
      to: '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/setup',
      params: { ...place, dataSourceId: itemId },
    } as never;
  }
  const base = place.workspaceId ? WORKSPACE : ORGANIZATION;
  const path = {
    list: base,
    new: `${base}/new`,
    review: `${base}/review`,
    discovery: `${WORKSPACE}/discovery`,
    item: `${base}/$itemId`,
    edit: `${base}/$itemId/edit`,
  }[screen];
  const search =
    screen === 'review'
      ? { item: itemId || undefined }
      : screen === 'edit'
        ? { from: versionId, feedback: feedbackId, within }
        : screen === 'new'
          ? { feedback: feedbackId }
          : screen === 'item' && within
            ? { within }
            : screen === 'list' && check
              ? { check }
              : {};
  // The router's types want each path spelled out; these are built from its own.
  return { to: path, params: { ...place, itemId }, search } as never;
}

export function useKnowledge() {
  const { organization, workspace } = useOrganization();
  const navigate = useNavigate();
  const place: Place = { organizationId: organization.id, workspaceId: workspace?.id };
  const nav: Nav = {
    go: (to) => void navigate(destination(to)),
    link: (to, children, as) => {
      const link = destination(to) as object;
      if (as === 'row') {
        return (
          <Link
            {...(link as { to: string })}
            className="grid min-h-14 gap-1 px-1 py-3 hover:bg-muted aria-[current]:font-semibold"
          >
            {children}
          </Link>
        );
      }
      return (
        <Button asChild variant={as === 'primary' ? 'default' : (as ?? 'link')}>
          <Link {...(link as { to: string })}>{children}</Link>
        </Button>
      );
    },
  };
  return {
    place,
    nav,
    access: knowledgeAccess(organization.role, workspace?.role, workspace !== undefined),
  };
}

/** A discovery looks through a workspace's data source, so the organization's screens have none. */
function useDiscoveryLink({ place, nav, access }: ReturnType<typeof useKnowledge>) {
  const { t } = useI18n();
  return place.workspaceId && access.write
    ? nav.link({ screen: 'discovery', place }, t.knowledge.discovery.open, 'outline')
    : undefined;
}

export function ListScreen({ check }: { check?: string }) {
  const knowledge = useKnowledge();
  return (
    <KnowledgeList
      key={check}
      check={check}
      {...knowledge}
      discovery={useDiscoveryLink(knowledge)}
    />
  );
}

/** On a data source's page: what waits for a check after it was pointed elsewhere. */
export function SourceKnowledge({ dataSourceId }: { dataSourceId: string }) {
  const { place, access, nav } = useKnowledge();
  return place.workspaceId ? (
    <SourceCheck
      place={{ ...place, workspaceId: place.workspaceId }}
      dataSourceId={dataSourceId}
      access={access}
      nav={nav}
    />
  ) : null;
}

export function DiscoveryScreen() {
  return <Discovery {...useKnowledge()} />;
}

export function NewScreen({ feedbackId }: { feedbackId?: string }) {
  return <KnowledgeNew feedbackId={feedbackId} {...useKnowledge()} />;
}

export function ItemScreen({ itemId, within }: { itemId: string; within?: string }) {
  return <KnowledgeItem key={itemId} itemId={itemId} within={within} {...useKnowledge()} />;
}

export function EditScreen(props: {
  itemId: string;
  versionId?: string;
  feedbackId?: string;
  within?: string;
}) {
  return <KnowledgeEdit key={props.itemId} {...props} {...useKnowledge()} />;
}

export function ReviewScreen({ selected }: { selected?: string }) {
  const knowledge = useKnowledge();
  return <ReviewQueue selected={selected} {...knowledge} discovery={useDiscoveryLink(knowledge)} />;
}
