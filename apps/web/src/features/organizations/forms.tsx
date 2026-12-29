import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { nameRule } from '@/lib/validate';

export function CreateOrganizationForm({ onCreated }: { onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const { busy, errors, formError, submit } = useForm({ name: nameRule });

  return (
    <form
      method="post"
      noValidate
      onSubmit={async (event) => {
        let id = '';
        const done = await submit(event, async ({ name }) => {
          id = (await call(client.api.organizations.post({ name }))).id;
        });
        if (done) onCreated(id);
      }}
      className="grid max-w-sm gap-4"
    >
      <Field name="name" label={t.organizations.name} required error={errors.name} />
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
