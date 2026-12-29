import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { AcceptInvitation } from '@/features/invitations/accept';
import { readInvitationToken } from '@/lib/invitation-token';

export const Route = createFileRoute('/invitations/accept')({ component: Accept });

function Accept() {
  const navigate = useNavigate();
  const [token, setToken] = useState(readInvitationToken);
  useEffect(() => {
    // A link opened in a tab already on this page changes only the fragment, without a reload.
    const read = () => setToken(readInvitationToken());
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return (
    <AcceptInvitation
      // A different link starts over: no earlier answer or error carries across.
      key={token}
      token={token}
      onAccepted={({ organizationId, workspaceId }) =>
        void (workspaceId
          ? navigate({
              to: '/o/$organizationId/w/$workspaceId',
              params: { organizationId, workspaceId },
            })
          : navigate({ to: '/o/$organizationId', params: { organizationId } }))
      }
    />
  );
}
