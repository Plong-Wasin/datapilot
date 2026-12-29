// The routes' side of these screens: who is here, and where the links go.
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, MessagesSquare } from 'lucide-react';
import { useWorkspace } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { Page } from '@/components/ui/states';
import { sourceAccess } from '@/features/data-sources/access';
import { useI18n } from '@/i18n';
import { ReportList } from './list';
import { ReportView } from './report';

function usePlace() {
  const { organization, workspace } = useWorkspace();
  return {
    place: { organizationId: organization.id, workspaceId: workspace.id },
    canAsk: sourceAccess(organization.role, workspace.role).query,
  };
}

export function Reports() {
  const { t } = useI18n();
  const { place, canAsk } = usePlace();
  return (
    <Page title={t.reports.title} help={t.reports.help}>
      <ReportList
        place={place}
        canAsk={canAsk}
        askLink={
          <Button asChild variant="outline">
            <Link to="/o/$organizationId/w/$workspaceId/conversations" params={place}>
              <MessagesSquare aria-hidden />
              {t.reports.ask}
            </Link>
          </Button>
        }
      />
    </Page>
  );
}

export function OpenReport({ reportId }: { reportId: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { place } = usePlace();
  return (
    <div className="grid min-w-0 content-start gap-4">
      <Link
        to="/o/$organizationId/w/$workspaceId/reports"
        params={place}
        className="flex min-h-11 items-center gap-2 justify-self-start text-primary"
      >
        <ArrowLeft aria-hidden className="size-5" />
        {t.reports.back}
      </Link>
      <ReportView
        // Another report starts anew: its draft title and errors are its own.
        key={reportId}
        place={place}
        reportId={reportId}
        onDeleted={() =>
          void navigate({ to: '/o/$organizationId/w/$workspaceId/reports', params: place })
        }
      />
    </div>
  );
}
