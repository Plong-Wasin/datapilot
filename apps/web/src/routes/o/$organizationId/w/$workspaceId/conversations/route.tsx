import { createFileRoute, Outlet } from '@tanstack/react-router';
import { ConversationsLayout } from '@/features/conversations/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/conversations')({
  component: () => (
    <ConversationsLayout>
      <Outlet />
    </ConversationsLayout>
  ),
});
