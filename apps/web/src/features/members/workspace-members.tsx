import { WORKSPACE_ROLES, type WorkspaceRole } from '@datapilot/contracts';
import { type FormEvent, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Select } from '@/components/ui/field';
import { Empty, ErrorText, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { Person } from './organization-members';
import { RoleSelect } from './role-select';

export type WorkspaceMember = {
  memberId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
};
export type Candidate = { memberId: string; name: string; email: string };

const workspaceApi = (organizationId: string, workspaceId: string) =>
  client.api.organizations({ organizationId }).workspaces({ workspaceId });

export function WorkspaceMemberList(props: {
  organizationId: string;
  workspaceId: string;
  selfEmail: string;
  members: WorkspaceMember[];
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const api = workspaceApi(props.organizationId, props.workspaceId);

  if (props.members.length === 0) return <Empty>{t.members.emptyWorkspace}</Empty>;
  return (
    <div className="grid gap-2">
      <ErrorText error={error} />
      <Rows>
        {props.members.map((member) => (
          <li key={member.memberId} className="flex flex-wrap items-center gap-3 py-3">
            <Person
              name={member.name}
              email={member.email}
              you={member.email === props.selfEmail}
            />
            <RoleSelect
              name={member.name}
              role={member.role}
              options={WORKSPACE_ROLES}
              onChange={async (role) => {
                await call(api.members({ memberId: member.memberId }).patch({ role }));
                props.onChanged();
              }}
            />
            <Confirm
              label={t.members.remove}
              name={fill(t.members.removeNamed, { name: member.name })}
              confirmLabel={fill(t.members.removeConfirm, { name: member.name })}
              disabled={busy}
              onConfirm={() =>
                void run(async () => {
                  await call(api.members({ memberId: member.memberId }).delete());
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

export function AddWorkspaceMemberForm(props: {
  organizationId: string;
  workspaceId: string;
  candidates: Candidate[];
  onAdded: () => void;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const form = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const done = await run(async () => {
      const api = workspaceApi(props.organizationId, props.workspaceId);
      await call(
        api.members.post({
          memberId: String(data.get('memberId')),
          role: String(data.get('role')) as WorkspaceRole,
        }),
      );
    });
    if (!done) return;
    form.current?.reset();
    props.onAdded();
  }

  return (
    <form ref={form} method="post" onSubmit={submit} className="grid max-w-sm gap-4">
      <Select name="memberId" label={t.members.person} required defaultValue="">
        <option value="" disabled>
          {t.members.choosePerson}
        </option>
        {props.candidates.map((person) => (
          <option key={person.memberId} value={person.memberId}>
            {person.name} ({person.email})
          </option>
        ))}
      </Select>
      <Select name="role" label={t.members.role} defaultValue="viewer">
        {WORKSPACE_ROLES.map((role) => (
          <option key={role} value={role}>
            {t.roles[role]}
          </option>
        ))}
      </Select>
      <ErrorText error={error} />
      <Button type="submit" disabled={busy}>
        {t.members.add}
      </Button>
    </form>
  );
}
