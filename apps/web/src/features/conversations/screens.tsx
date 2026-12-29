// The routes' side of these screens: who is here, and where the links go.
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Plus } from 'lucide-react';
import { createContext, type ReactNode, useContext } from 'react';
import { useWorkspace } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { Page } from '@/components/ui/states';
import { sourceAccess } from '@/features/data-sources/access';
import { useKnowledge } from '@/features/knowledge/screens';
import { fill, useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';
import { listConversations } from './api';
import { ConversationList } from './conversation-list';
import { names } from './run-view';
import { Start } from './start';
import { Thread } from './thread';

const Refresh = createContext<() => void>(() => {});

export function useConversations() {
  const { organization, workspace, contacts } = useWorkspace();
  const place = { organizationId: organization.id, workspaceId: workspace.id };
  // Asking takes what querying takes: an owner, a workspace admin or an analyst.
  const access = sourceAccess(organization.role, workspace.role);
  return {
    place,
    access,
    // An organization's admins connect providers; a workspace admin may choose its model.
    models: {
      href:
        organization.role !== 'member'
          ? `/o/${organization.id}/models`
          : workspace.role === 'admin'
            ? `/o/${organization.id}/w/${workspace.id}/models`
            : undefined,
      contacts,
    },
  };
}

export function Viewer() {
  const { t } = useI18n();
  const { contacts } = useWorkspace();
  return (
    <Page title={t.conversations.title}>
      <div className="grid max-w-prose gap-2 text-muted-foreground">
        <p>{t.conversations.setup.viewer}</p>
        {contacts.length > 0 ? (
          <p className="[overflow-wrap:anywhere]">
            {fill(t.conversations.failure.contacts, { names: names(contacts) })}
          </p>
        ) : null}
      </div>
    </Page>
  );
}

/** The list beside the conversation on a wide screen. On a phone, below a new one only. */
export function ConversationsLayout({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { place, access } = useConversations();
  const { conversationId } = useParams({ strict: false }) as { conversationId?: string };
  const loaded = useLoad(`${place.workspaceId}/${access.query}`, async () =>
    access.query ? listConversations(place) : [],
  );
  if (!access.query) return <Viewer />;
  return (
    <Refresh value={() => void loaded.reload()}>
      <div className="grid min-w-0 content-start gap-8 xl:grid-cols-[14rem_minmax(0,48rem)]">
        <div
          className={`content-start gap-4 xl:order-first xl:grid ${conversationId ? 'hidden' : 'order-last grid'}`}
        >
          {/* Below the box for a new one, a link to a new one says nothing. */}
          <Button
            asChild
            variant="outline"
            className={conversationId ? '' : 'hidden xl:inline-flex'}
          >
            <Link to="/o/$organizationId/w/$workspaceId/conversations" params={place}>
              <Plus aria-hidden />
              {t.conversations.newConversation}
            </Link>
          </Button>
          <ConversationList
            loaded={loaded}
            link={(id, title) => (
              <Link
                to="/o/$organizationId/w/$workspaceId/conversations/$conversationId"
                params={{ ...place, conversationId: id }}
                className="flex min-h-11 items-center rounded-md px-2 [overflow-wrap:anywhere] hover:bg-muted aria-[current=page]:bg-muted aria-[current=page]:font-semibold"
              >
                <span className="line-clamp-2 min-w-0">{title}</span>
              </Link>
            )}
          />
        </div>
        <div className="grid min-w-0 content-start gap-4">
          {conversationId ? (
            <Link
              to="/o/$organizationId/w/$workspaceId/conversations"
              params={place}
              className="flex min-h-11 items-center gap-2 justify-self-start text-primary xl:hidden"
            >
              <ArrowLeft aria-hidden className="size-5" />
              {t.conversations.back}
            </Link>
          ) : null}
          {children}
        </div>
      </div>
    </Refresh>
  );
}

export function NewConversation() {
  const navigate = useNavigate();
  const refresh = useContext(Refresh);
  const { place, models, access } = useConversations();
  return (
    <Start
      place={place}
      models={models}
      manageSources={access.manage}
      sourcesLink={(words) => (
        <Button asChild variant="outline" className="justify-self-start text-foreground">
          <Link to="/o/$organizationId/w/$workspaceId/data-sources" params={place}>
            {words}
          </Link>
        </Button>
      )}
      onStarted={(conversationId) => {
        refresh();
        void navigate({
          to: '/o/$organizationId/w/$workspaceId/conversations/$conversationId',
          params: { ...place, conversationId },
        });
      }}
    />
  );
}

export function OpenConversation({ conversationId }: { conversationId: string }) {
  const navigate = useNavigate();
  const refresh = useContext(Refresh);
  const { place, models } = useConversations();
  const knowledge = useKnowledge();
  const { t } = useI18n();
  return (
    <Thread
      // Another conversation starts anew: its draft and scroll position are its own.
      key={conversationId}
      place={place}
      conversationId={conversationId}
      models={models}
      knowledge={knowledge}
      newConversation={
        <Button asChild variant="outline" className="justify-self-start">
          <Link to="/o/$organizationId/w/$workspaceId/conversations" params={place}>
            <Plus aria-hidden />
            {t.conversations.newConversation}
          </Link>
        </Button>
      }
      onChanged={refresh}
      onDeleted={() => {
        refresh();
        void navigate({ to: '/o/$organizationId/w/$workspaceId/conversations', params: place });
      }}
    />
  );
}
