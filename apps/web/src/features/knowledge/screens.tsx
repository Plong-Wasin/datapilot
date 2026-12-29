// The routes' side of these screens: who is here, and where the links go.
import { Link, useNavigate } from '@tanstack/react-router';
import { useOrganization } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { knowledgeAccess, type Place } from './api';
import { KnowledgeEdit, KnowledgeNew } from './editor';
import { KnowledgeItem } from './item';
import { KnowledgeList } from './list';
import type { Nav, Target } from './nav';
import { ReviewQueue } from './review';

const WORKSPACE = '/o/$organizationId/w/$workspaceId/knowledge';
const ORGANIZATION = '/o/$organizationId/knowledge';

function destination({ screen, place, itemId = '', versionId, feedbackId }: Target) {
  const base = place.workspaceId ? WORKSPACE : ORGANIZATION;
  const path = {
    list: base,
    new: `${base}/new`,
    review: `${base}/review`,
    item: `${base}/$itemId`,
    edit: `${base}/$itemId/edit`,
  }[screen];
  const search =
    screen === 'review'
      ? { item: itemId || undefined }
      : screen === 'edit'
        ? { from: versionId }
        : screen === 'new'
          ? { feedback: feedbackId }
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
            className="grid min-h-14 gap-1 px-1 py-3 hover:bg-muted"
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

export function ListScreen() {
  return <KnowledgeList {...useKnowledge()} />;
}

export function NewScreen({ feedbackId }: { feedbackId?: string }) {
  return <KnowledgeNew feedbackId={feedbackId} {...useKnowledge()} />;
}

export function ItemScreen({ itemId }: { itemId: string }) {
  return <KnowledgeItem key={itemId} itemId={itemId} {...useKnowledge()} />;
}

export function EditScreen({ itemId, versionId }: { itemId: string; versionId?: string }) {
  return <KnowledgeEdit key={itemId} itemId={itemId} versionId={versionId} {...useKnowledge()} />;
}

export function ReviewScreen({ selected }: { selected?: string }) {
  return <ReviewQueue selected={selected} {...useKnowledge()} />;
}
