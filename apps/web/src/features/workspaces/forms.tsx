import { WORKSPACE_ROLES, type WorkspaceRole } from '@datapilot/contracts';
import { type FormEvent, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';
import { ErrorText, Notice } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { focusHeading } from '@/lib/navigation';
import { browserTimeZone, timeZoneChoices } from '@/lib/time-zone';
import { useAction } from '@/lib/use-action';
import { useForm } from '@/lib/use-form';
import { nameRule } from '@/lib/validate';

export function CreateWorkspaceForm(props: {
  organizationId: string;
  onCreated: (id: string) => void;
}) {
  const { t } = useI18n();
  const { busy, errors, formError, submit } = useForm({ name: nameRule });
  const form = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={form}
      method="post"
      noValidate
      onSubmit={async (event) => {
        let id = '';
        const done = await submit(event, async ({ name }) => {
          const api = client.api.organizations({ organizationId: props.organizationId });
          const timeZone = browserTimeZone();
          id = (await call(api.workspaces.post({ name, timeZone }))).id;
        });
        if (!done) return;
        form.current?.reset();
        props.onCreated(id);
      }}
      className="grid max-w-sm gap-4"
    >
      <Field name="name" label={t.workspaces.name} required error={errors.name} />
      <ErrorText error={formError} />
      <Button type="submit" disabled={busy}>
        {t.workspaces.create}
      </Button>
    </form>
  );
}

/** The zone that answers count days and months in. */
export function TimeZoneForm(props: {
  timeZone: string;
  onSave: (timeZone: string) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const [chosen, setChosen] = useState(props.timeZone);
  const [saved, setSaved] = useState(false);
  const choices = useMemo(() => timeZoneChoices(props.timeZone), [props.timeZone]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    setSaved(
      await run(async () => {
        await props.onSave(chosen);
      }),
    );
  }

  return (
    <form method="post" onSubmit={submit} className="grid max-w-sm gap-4">
      <Select
        label={t.workspaces.timeZone}
        hint={t.workspaces.timeZoneHelp}
        value={chosen}
        onChange={(event) => {
          setSaved(false);
          setChosen(event.target.value);
        }}
      >
        {choices.map((each) => (
          <option key={each.name} value={each.name}>
            {each.label}
          </option>
        ))}
      </Select>
      <ErrorText error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {t.workspaces.saveTimeZone}
        </Button>
        <span role="status" className="text-muted-foreground">
          {saved ? t.app.saved : ''}
        </span>
      </div>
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
  const [role, setRole] = useState<WorkspaceRole>('admin');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const done = await run(async () => {
      const api = client.api
        .organizations({ organizationId: props.organizationId })
        .workspaces({ workspaceId: props.workspaceId });
      await call(api.members.post({ memberId: props.memberId, role }));
    });
    if (!done) return;
    // This notice is about to go, and the focus with it.
    focusHeading();
    props.onJoined();
  }

  return (
    <Notice>
      <h2 className="font-semibold">{t.workspaces.notJoinedTitle}</h2>
      <p>{t.workspaces.notJoinedHelp}</p>
      <form method="post" onSubmit={submit} className="grid justify-items-start gap-3">
        <Select
          label={t.workspaces.joinAs}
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
        <Button type="submit" disabled={busy}>
          {t.workspaces.join}
        </Button>
      </form>
      <ErrorText error={error} />
    </Notice>
  );
}
