import { WORKSPACE_ROLES, type WorkspaceRole } from '@datapilot/contracts';
import { type FormEvent, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';
import { ErrorText, Notice } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';

export function CreateWorkspaceForm(props: {
  organizationId: string;
  onCreated: (id: string) => void;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const form = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '');
    let id = '';
    const done = await run(async () => {
      const api = client.api.organizations({ organizationId: props.organizationId });
      id = (await call(api.workspaces.post({ name }))).id;
    });
    if (!done) return;
    form.current?.reset();
    props.onCreated(id);
  }

  return (
    <form ref={form} method="post" onSubmit={submit} className="grid max-w-sm gap-4">
      <Field name="name" label={t.workspaces.name} maxLength={100} required />
      <ErrorText error={error} />
      <Button type="submit" disabled={busy}>
        {t.workspaces.create}
      </Button>
    </form>
  );
}

/** For an organization owner or admin who is not in the workspace yet. */
export function JoinWorkspaceForm(props: {
  organizationId: string;
  workspaceId: string;
  memberId: string;
  onJoined: () => void;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const role = String(new FormData(event.currentTarget).get('role')) as WorkspaceRole;
    const done = await run(async () => {
      const api = client.api
        .organizations({ organizationId: props.organizationId })
        .workspaces({ workspaceId: props.workspaceId });
      await call(api.members.post({ memberId: props.memberId, role }));
    });
    if (done) props.onJoined();
  }

  return (
    <Notice>
      <h2 className="font-semibold">{t.workspaces.notJoinedTitle}</h2>
      <p>{t.workspaces.notJoinedHelp}</p>
      <form method="post" onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <Select name="role" label={t.workspaces.joinAs} defaultValue="viewer" className="min-w-44">
          {WORKSPACE_ROLES.map((role) => (
            <option key={role} value={role}>
              {t.roles[role]}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={busy}>
          {t.workspaces.join}
        </Button>
      </form>
      <ErrorText error={error} />
    </Notice>
  );
}
