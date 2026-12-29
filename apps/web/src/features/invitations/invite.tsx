import type { OrganizationRole } from '@datapilot/contracts';
import { type FormEvent, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Field, Select } from '@/components/ui/field';
import { Empty, ErrorText, Notice, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { grantable } from '../members/organization-members';

export function InviteForm(props: {
  organizationId: string;
  actorRole: OrganizationRole;
  onInvited: () => void;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const [made, setMade] = useState<{ email: string; link: string }>();
  const [copied, setCopied] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setMade(undefined);
    setCopied(false);
    const done = await run(async () => {
      const api = client.api.organizations({ organizationId: props.organizationId });
      const answer = await call(
        api.invitations.post({
          email: String(data.get('email')),
          role: String(data.get('role')) as OrganizationRole,
        }),
      );
      setMade({ email: answer.invitation.email, link: answer.link });
    });
    if (!done) return;
    form.current?.reset();
    props.onInvited();
  }

  return (
    <div className="grid gap-4">
      <form ref={form} method="post" onSubmit={submit} className="grid max-w-sm gap-4">
        <Field name="email" type="email" label={t.invitations.email} required />
        <Select name="role" label={t.invitations.role} defaultValue="member">
          {grantable(props.actorRole).map((role) => (
            <option key={role} value={role}>
              {t.roles[role]}
            </option>
          ))}
        </Select>
        <ErrorText error={error} />
        <Button type="submit" disabled={busy}>
          {t.invitations.send}
        </Button>
      </form>
      {made ? (
        <Notice>
          <h3 className="font-semibold break-all">
            {fill(t.invitations.linkTitle, { email: made.email })}
          </h3>
          <p>{t.invitations.linkWarning}</p>
          <div className="text-foreground">
            <Field
              label={t.invitations.link}
              value={made.link}
              readOnly
              onFocus={(event) => event.target.select()}
            />
          </div>
          <Button
            variant="outline"
            className="justify-self-start text-foreground"
            onClick={() =>
              // Without clipboard access the link is still there to select by hand.
              void navigator.clipboard?.writeText(made.link).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? t.invitations.copied : t.invitations.copy}
          </Button>
        </Notice>
      ) : null}
    </div>
  );
}

export type Invitation = {
  id: string;
  email: string;
  role: OrganizationRole;
  expiresAt: Date | string;
};

export function InvitationList(props: {
  organizationId: string;
  invitations: Invitation[];
  onChanged: () => void;
}) {
  const { t, language } = useI18n();
  const { busy, error, run } = useAction();
  if (props.invitations.length === 0) return <Empty>{t.invitations.none}</Empty>;
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  return (
    <div className="grid gap-2">
      <ErrorText error={error} />
      <Rows>
        {props.invitations.map((invitation) => (
          <li key={invitation.id} className="flex flex-wrap items-center gap-3 py-3">
            <div className="min-w-0 flex-1 basis-48">
              <p className="font-medium break-all">{invitation.email}</p>
              <p className="text-sm text-muted-foreground">
                {t.roles[invitation.role]},{' '}
                {fill(t.invitations.expires, {
                  date: date.format(new Date(invitation.expiresAt)),
                })}
              </p>
            </div>
            <Confirm
              label={t.invitations.revoke}
              name={fill(t.invitations.revokeNamed, { email: invitation.email })}
              confirmLabel={fill(t.invitations.revokeNamed, { email: invitation.email })}
              disabled={busy}
              onConfirm={() =>
                void run(async () => {
                  const api = client.api.organizations({ organizationId: props.organizationId });
                  await call(api.invitations({ invitationId: invitation.id }).delete());
                  props.onChanged();
                })
              }
            />
          </li>
        ))}
      </Rows>
    </div>
  );
}
