import { createFileRoute } from '@tanstack/react-router';
import { DiscoveryScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/discovery')({
  component: DiscoveryScreen,
});
