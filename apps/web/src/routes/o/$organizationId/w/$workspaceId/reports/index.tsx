import { createFileRoute } from '@tanstack/react-router';
import { Reports } from '@/features/reports/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/reports/')({
  component: Reports,
});
