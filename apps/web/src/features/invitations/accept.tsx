import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client, getSession, signOut } from '@/lib/api';
import { forgetInvitationToken } from '@/lib/invitation-token';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { SignInForm, SignUpForm } from '../auth/forms';

/** Works signed in, signed out and for a new account. */
export function AcceptInvitation(props: {
  token: string | null;
  onAccepted: (organizationId: string) => void;
}) {
  const { t } = useI18n();
  const session = useLoad('session', getSession);
  const [hasAccount, setHasAccount] = useState(false);
  const { busy, error, run } = useAction();

  if (!props.token) return <p>{t.invitations.noToken}</p>;
  if (session.error) return <LoadFailure error={session.error} onRetry={session.reload} />;
  if (session.loading) return <Loading />;

  if (!session.data) {
    const Form = hasAccount ? SignInForm : SignUpForm;
    return (
      <div className="grid gap-4">
        <p className="text-muted-foreground">{t.invitations.acceptHelp}</p>
        <Form onDone={() => void session.reload()} />
        <Button
          variant="link"
          className="justify-self-start"
          onClick={() => setHasAccount(!hasAccount)}
        >
          {hasAccount ? t.auth.toSignUp : t.auth.toSignIn}
        </Button>
      </div>
    );
  }

  const token = props.token;
  async function accept() {
    let organizationId = '';
    const done = await run(async () => {
      organizationId = (await call(client.api.invitations.accept.post({ token }))).organizationId;
    });
    if (!done) return;
    forgetInvitationToken();
    props.onAccepted(organizationId);
  }

  return (
    <div className="grid justify-items-start gap-4">
      <p className="break-all">{fill(t.auth.signedInAs, { email: session.data.user.email })}</p>
      <ErrorText error={error} />
      <Button disabled={busy} onClick={() => void accept()}>
        {t.invitations.accept}
      </Button>
      <Button
        variant="link"
        onClick={() =>
          void run(async () => {
            await signOut();
            setHasAccount(true);
            await session.reload();
          })
        }
      >
        {t.invitations.otherAccount}
      </Button>
    </div>
  );
}
