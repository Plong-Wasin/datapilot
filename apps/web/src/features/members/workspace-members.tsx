import { WORKSPACE_ROLES, type WorkspaceRole } from '@datapilot/contracts';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Select } from '@/components/ui/field';
import { Empty, ErrorText, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useForm } from '@/lib/use-form';
import { chosenRule } from '@/lib/validate';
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
              scope="workspace"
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
              consequence={t.members.removeWorkspaceHelp}
              confirmLabel={fill(t.members.removeConfirm, { name: member.name })}
              disabled={busy}
              onConfirm={() =>
                run(async () => {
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
  const { busy, errors, formError, submit } = useForm(
    { memberId: chosenRule },
    { ALREADY_MEMBER: 'memberId' },
  );
  const [role, setRole] = useState<WorkspaceRole>('viewer');
  const form = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={async (event) => {
        const done = await submit(event, async ({ memberId }) => {
          const api = workspaceApi(props.organizationId, props.workspaceId);
          await call(api.members.post({ memberId, role }));
        });
        if (!done) return;
        form.current?.reset();
        setRole('viewer');
        props.onAdded();
      }}
      className="grid max-w-sm gap-4"
    >
      <Select
        name="memberId"
        label={t.members.person}
        required
        defaultValue=""
        error={errors.memberId}
      >
        <option value="" disabled>
          {t.members.choosePerson}
        </option>
        {props.candidates.map((person) => (
          <option key={person.memberId} value={person.memberId}>
            {person.name} ({person.email})
          </option>
        ))}
      </Select>
      <Select
        label={t.members.role}
        hint={t.roleHelp.workspace[role]}
        value={role}
        onChange={(event) => setRole(event.target.value as WorkspaceRole)}
      >
        {WORKSPACE_ROLES.map((each) => (
          <option key={each} value={each}>
            {t.roles[each]}
          </option>
        ))}
      </Select>
      <ErrorText error={formError} />
      <Button type="submit" disabled={busy}>
        {t.members.add}
      </Button>
    </form>
  );
}
