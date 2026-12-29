import { createFileRoute, Outlet } from '@tanstack/react-router';
import { ChatLayout } from '@/features/chat/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/conversations')({
  component: () => (
    <ChatLayout>
      <Outlet />
    </ChatLayout>
  ),
});
