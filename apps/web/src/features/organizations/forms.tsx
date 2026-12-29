import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { browserTimeZone } from '@/lib/time-zone';
import { useForm } from '@/lib/use-form';
import { nameRule } from '@/lib/validate';

export function CreateOrganizationForm({
  onCreated,
}: {
  /** Without a workspace id when the organization was made and its first workspace was not. */
  onCreated: (organizationId: string, workspaceId?: string) => void;
}) {
  const { t } = useI18n();
  const { busy, errors, formError, submit } = useForm({ name: nameRule, workspace: nameRule });
  // Follows the language until the person types.
  const [typed, setTyped] = useState<string>();

  return (
    <form
      method="post"
      noValidate
      onSubmit={async (event) => {
        let id = '';
        let workspaceId: string | undefined;
        const done = await submit(event, async ({ name, workspace }) => {
          id = (await call(client.api.organizations.post({ name }))).id;
          // The organization stays when this fails: its list says how to go on.
          const api = client.api.organizations({ organizationId: id });
          workspaceId = await call(
            api.workspaces.post({ name: workspace, timeZone: browserTimeZone() }),
          ).then(
            (made) => made.id,
            () => undefined,
          );
        });
        if (done) onCreated(id, workspaceId);
      }}
      className="grid max-w-sm gap-4"
    >
      <Field name="name" label={t.organizations.name} required error={errors.name} />
      <Field
        name="workspace"
        label={t.organizations.firstWorkspace}
        hint={t.workspaces.help}
        value={typed ?? t.organizations.firstWorkspaceName}
        onChange={(event) => setTyped(event.target.value)}
        required
        error={errors.workspace}
      />
      <ErrorText error={formError} />
      <Button type="submit" disabled={busy}>
        {t.organizations.create}
      </Button>
    </form>
  );
}

/** For renaming an organization or a workspace. */
export function RenameForm(props: {
  label: string;
  name: string;
  onRename: (name: string) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const { busy, errors, formError, submit } = useForm({ name: nameRule });
  const [saved, setSaved] = useState(false);

  return (
    <form
      method="post"
      noValidate
      onSubmit={async (event) => {
        setSaved(false);
        setSaved(
          await submit(event, async ({ name }) => {
            await props.onRename(name);
          }),
        );
      }}
      className="grid max-w-sm gap-4"
    >
      <Field
        key={props.name}
        name="name"
        label={props.label}
        defaultValue={props.name}
        required
        error={errors.name}
      />
      <ErrorText error={formError} />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {t.app.save}
        </Button>
        <span role="status" className="text-muted-foreground">
          {saved ? t.app.saved : ''}
        </span>
      </div>
    </form>
  );
}
