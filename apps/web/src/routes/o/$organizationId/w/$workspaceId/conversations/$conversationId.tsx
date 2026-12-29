import { createFileRoute } from '@tanstack/react-router';
import { OpenConversation } from '@/features/conversations/screens';

export const Route = createFileRoute(
  '/o/$organizationId/w/$workspaceId/conversations/$conversationId',
)({ component: Conversation });

function Conversation() {
  return <OpenConversation conversationId={Route.useParams().conversationId} />;
}
