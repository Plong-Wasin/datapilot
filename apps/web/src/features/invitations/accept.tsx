import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { ApiError, call, client, getSession, signOut } from '@/lib/api';
import { forgetInvitationToken } from '@/lib/invitation-token';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { SignInForm, SignUpForm } from '../auth/forms';
import { AuthLayout } from '../auth/layout';

type Accepted = { organizationId: string; workspaceId: string | null };

const invalid = (error: unknown) =>
  error instanceof ApiError && error.code === 'INVITATION_INVALID';

/** Works signed in, signed out and for a new account. */
export function AcceptInvitation(props: {
  token: string | null;
  onAccepted: (accepted: Accepted) => void;
}) {
  const { t } = useI18n();
  const { token } = props;
  const session = useLoad('session', getSession);
  const preview = useLoad(token ?? '', async () =>
    token ? call(client.api.invitations.preview.post({ token })) : null,
  );
  const [hasAccount, setHasAccount] = useState(false);
  const { busy, error, run } = useAction();

  const home = (
    // A plain link: it leaves this page whatever the router holds.
    <a href="/" className="flex min-h-11 items-center text-primary underline">
      {t.app.backHome}
    </a>
  );

  if (!token) {
    return (
      <AuthLayout title={t.invitations.acceptTitle}>
        <p>{t.invitations.noToken}</p>
        {home}
      </AuthLayout>
    );
  }
  if (invalid(preview.error) || invalid(error)) {
    forgetInvitationToken();
    return (
      <AuthLayout title={t.invitations.invalidTitle}>
        <p>{t.invitations.invalidHelp}</p>
        <p>{t.invitations.invalidAsk}</p>
        {home}
      </AuthLayout>
    );
  }
  const failed = preview.error ?? session.error;
  if (failed || !preview.data || session.loading) {
    return (
      <AuthLayout title={t.invitations.acceptTitle}>
        {failed ? (
          <LoadFailure
            error={failed}
            onRetry={() => void Promise.all([preview.reload(), session.reload()])}
          />
        ) : (
          <Loading />
        )}
      </AuthLayout>
    );
  }

  const { organizationName, inviterName, role, workspace, email } = preview.data;
  const current = session.data?.user.email;
  const Form = hasAccount ? SignInForm : SignUpForm;

  async function accept() {
    let accepted: Accepted | undefined;
    const done = await run(async () => {
      accepted = await call(client.api.invitations.accept.post({ token: token as string }));
    });
    if (!done || !accepted) return;
    forgetInvitationToken();
    props.onAccepted(accepted);
  }

  return (
    <AuthLayout title={t.invitations.acceptTitle}>
      <div className="grid gap-2 break-words">
        <p className="text-lg font-medium">
          {fill(t.invitations.preview, {
            inviter: inviterName,
            organization: organizationName,
            role: t.roles[role],
          })}
        </p>
        <p className="text-muted-foreground">
          {role === 'member' ? t.roleHelp.self.member : t.roleHelp.organization[role]}
        </p>
        {workspace ? (
          <>
            <p>
              {fill(t.invitations.previewWorkspace, {
                workspace: workspace.name,
                role: t.roles[workspace.role],
              })}
            </p>
            <p className="text-muted-foreground">{t.roleHelp.workspace[workspace.role]}</p>
          </>
        ) : null}
      </div>
      {current === undefined ? (
        <div className="grid gap-4">
          <p>{t.invitations.acceptHelp}</p>
          <Form key={String(hasAccount)} email={email} onDone={() => void session.reload()} />
          <Button
            variant="link"
            className="justify-self-start"
            onClick={() => setHasAccount(!hasAccount)}
          >
            {hasAccount ? t.auth.toSignUp : t.auth.toSignIn}
          </Button>
        </div>
      ) : current.toLowerCase() === email ? (
        <div className="grid justify-items-start gap-4">
          <p className="break-all">{fill(t.auth.signedInAs, { email: current })}</p>
          <ErrorText error={error} />
          <Button disabled={busy} onClick={() => void accept()}>
            {t.invitations.accept}
          </Button>
          {error ? home : null}
        </div>
      ) : (
        <div className="grid justify-items-start gap-4">
          <p className="break-all">{fill(t.invitations.wrongAccount, { current, email })}</p>
          <ErrorText error={error} />
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await signOut();
                setHasAccount(false);
                await session.reload();
              })
            }
          >
            {t.invitations.switchAccount}
          </Button>
          {home}
        </div>
      )}
    </AuthLayout>
  );
}
