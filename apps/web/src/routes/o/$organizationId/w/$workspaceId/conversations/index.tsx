import { createFileRoute } from '@tanstack/react-router';
import { NewConversation } from '@/features/chat/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/conversations/')({
  component: NewConversation,
});
