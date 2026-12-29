import { createFileRoute } from '@tanstack/react-router';
import { NewScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/new')({
  component: NewScreen,
});
