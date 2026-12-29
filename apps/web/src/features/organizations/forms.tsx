import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';

export function CreateOrganizationForm({ onCreated }: { onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '');
    let id = '';
    const done = await run(async () => {
      id = (await call(client.api.organizations.post({ name }))).id;
    });
    if (done) onCreated(id);
  }

  return (
    <form method="post" onSubmit={submit} className="grid max-w-sm gap-4">
      <Field name="name" label={t.organizations.name} maxLength={100} required />
      <ErrorText error={error} />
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
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '');
    setSaved(false);
    setSaved(
      await run(async () => {
        await props.onRename(name);
      }),
    );
  }

  return (
    <form method="post" onSubmit={submit} className="grid max-w-sm gap-4">
      <Field
        key={props.name}
        name="name"
        label={props.label}
        defaultValue={props.name}
        maxLength={100}
        required
      />
      <ErrorText error={error} />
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
