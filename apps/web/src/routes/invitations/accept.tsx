import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { AuthLayout } from '@/features/auth/layout';
import { AcceptInvitation } from '@/features/invitations/accept';
import { useI18n } from '@/i18n';
import { readInvitationToken } from '@/lib/invitation-token';

export const Route = createFileRoute('/invitations/accept')({ component: Accept });

function Accept() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [token, setToken] = useState(readInvitationToken);
  useEffect(() => {
    // A link opened in a tab already on this page changes only the fragment, without a reload.
    const read = () => setToken(readInvitationToken());
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return (
    <AuthLayout title={t.invitations.acceptTitle}>
      <AcceptInvitation
        token={token}
        onAccepted={(organizationId) =>
          void navigate({ to: '/o/$organizationId', params: { organizationId } })
        }
      />
    </AuthLayout>
  );
}
