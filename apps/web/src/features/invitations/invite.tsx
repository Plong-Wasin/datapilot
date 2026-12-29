import { type OrganizationRole, WORKSPACE_ROLES, type WorkspaceRole } from '@datapilot/contracts';
import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { CopyButton } from '@/components/ui/copy-button';
import { Field, Select } from '@/components/ui/field';
import { Empty, ErrorText, Notice, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useForm } from '@/lib/use-form';
import { emailRule } from '@/lib/validate';
import { grantable } from '../members/organization-members';

export function InviteForm(props: {
  organizationId: string;
  actorRole: OrganizationRole;
  workspaces: Workspace[];
  onInvited: () => void;
}) {
  const { t } = useI18n();
  const { busy, errors, formError, submit } = useForm(
    { email: emailRule },
    { ALREADY_MEMBER: 'email', VALIDATION: 'email' },
  );
  // With one workspace there is nothing to choose between.
  const only = props.workspaces.length === 1 ? (props.workspaces[0]?.id ?? '') : '';
  const [role, setRole] = useState<OrganizationRole>('member');
  const [workspaceId, setWorkspaceId] = useState(only);
  const [workspaceRole, setWorkspaceRole] = useState<WorkspaceRole>('analyst');
  const [made, setMade] = useState<{ email: string; link: string; replaced: boolean }>();
  const form = useRef<HTMLFormElement>(null);
  const link = useRef<HTMLDivElement>(null);

  // The link is shown once and lands below the form: it is brought to the person.
  useEffect(() => {
    if (!made) return;
    const field = link.current?.querySelector('input');
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'center' });
  }, [made]);

  return (
    <div className="grid gap-4">
      <form
        ref={form}
        method="post"
        noValidate
        onSubmit={async (event) => {
          setMade(undefined);
          const done = await submit(event, async ({ email }) => {
            const api = client.api.organizations({ organizationId: props.organizationId });
            const answer = await call(
              api.invitations.post({
                email: email.trim(),
                role,
                workspace: workspaceId ? { workspaceId, role: workspaceRole } : undefined,
              }),
            );
            setMade({
              email: answer.invitation.email,
              link: answer.link,
              replaced: answer.replaced,
            });
          });
          if (!done) return;
          form.current?.reset();
          props.onInvited();
        }}
        className="grid max-w-sm gap-4"
      >
        <Field
          name="email"
          type="email"
          label={t.invitations.email}
          required
          error={errors.email}
        />
        <Select
          label={t.invitations.role}
          hint={t.roleHelp.organization[role]}
          value={role}
          onChange={(event) => setRole(event.target.value as OrganizationRole)}
        >
          {grantable(props.actorRole).map((each) => (
            <option key={each} value={each}>
              {t.roles[each]}
            </option>
          ))}
        </Select>
        {props.workspaces.length > 0 ? (
          <Select
            label={t.invitations.workspace}
            value={workspaceId}
            onChange={(event) => setWorkspaceId(event.target.value)}
          >
            <option value="">{t.invitations.noWorkspace}</option>
            {props.workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </Select>
        ) : null}
        {workspaceId ? (
          <Select
            label={t.invitations.workspaceRole}
            hint={t.roleHelp.workspace[workspaceRole]}
            value={workspaceRole}
            onChange={(event) => setWorkspaceRole(event.target.value as WorkspaceRole)}
          >
            {WORKSPACE_ROLES.map((each) => (
              <option key={each} value={each}>
                {t.roles[each]}
              </option>
            ))}
          </Select>
        ) : null}
        <ErrorText error={formError} />
        <Button type="submit" disabled={busy}>
          {t.invitations.send}
        </Button>
      </form>
      {made ? (
        <div ref={link}>
          <Notice>
            <h3 className="font-semibold">
              {t.invitations.linkTitle}
              <span className="block break-all">{made.email}</span>
            </h3>
            {made.replaced ? <p className="font-semibold">{t.invitations.replaced}</p> : null}
            <p>{t.invitations.linkWarning}</p>
            <Field
              label={t.invitations.link}
              value={made.link}
              readOnly
              onFocus={(event) => event.target.select()}
            />
            <CopyButton text={made.link} label={t.invitations.copy} />
          </Notice>
        </div>
      ) : null}
    </div>
  );
}

export type Invitation = {
  id: string;
  email: string;
  role: OrganizationRole;
  workspaceId: string | null;
  workspaceRole: WorkspaceRole | null;
  expiresAt: Date | string;
};

export function InvitationList(props: {
  organizationId: string;
  invitations: Invitation[];
  workspaces: Workspace[];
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
        {props.invitations.map((invitation) => {
          const workspace = props.workspaces.find((each) => each.id === invitation.workspaceId);
          return (
            <li key={invitation.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="font-medium break-all">{invitation.email}</p>
                <p className="text-sm break-words text-muted-foreground">
                  {t.roles[invitation.role]},{' '}
                  {workspace && invitation.workspaceRole
                    ? `${fill(t.invitations.inWorkspace, {
                        workspace: workspace.name,
                        role: t.roles[invitation.workspaceRole],
                      })}, `
                    : ''}
                  {fill(t.invitations.expires, {
                    date: date.format(new Date(invitation.expiresAt)),
                  })}
                </p>
              </div>
              <Confirm
                label={t.invitations.revoke}
                name={fill(t.invitations.revokeNamed, { email: invitation.email })}
                consequence={fill(t.invitations.revokeHelp, { email: invitation.email })}
                cancelLabel={t.invitations.keep}
                confirmLabel={t.invitations.revokeConfirm}
                disabled={busy}
                onConfirm={() =>
                  run(async () => {
                    const api = client.api.organizations({ organizationId: props.organizationId });
                    await call(api.invitations({ invitationId: invitation.id }).delete());
                    props.onChanged();
                  })
                }
              />
            </li>
          );
        })}
      </Rows>
    </div>
  );
}
