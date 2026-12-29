import { createFileRoute } from '@tanstack/react-router';
import { ListScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/knowledge/')({
  component: ListScreen,
});
