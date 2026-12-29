import { createFileRoute } from '@tanstack/react-router';
import { OpenReport } from '@/features/reports/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/reports/$reportId')({
  component: Report,
});

function Report() {
  const { reportId } = Route.useParams();
  return <OpenReport reportId={reportId} />;
}
