import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { signIn, signUp } from '@/lib/api';
import { useAction } from '@/lib/use-action';

const value = (form: FormData, name: string) => String(form.get(name) ?? '');

export function SignUpForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const done = await run(async () => {
      await signUp({
        name: value(form, 'name'),
        email: value(form, 'email'),
        password: value(form, 'password'),
      });
    });
    if (done) onDone();
  }

  return (
    <form method="post" onSubmit={submit} className="grid gap-4">
      <Field name="name" label={t.auth.name} autoComplete="name" required />
      <Field name="email" type="email" label={t.auth.email} autoComplete="email" required />
      <Field
        name="password"
        type="password"
        label={t.auth.password}
        hint={t.auth.passwordHint}
        autoComplete="new-password"
        required
      />
      <ErrorText error={error} />
      <Button type="submit" disabled={busy}>
        {t.auth.signUp}
      </Button>
    </form>
  );
}

export function SignInForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const done = await run(async () => {
      await signIn({ email: value(form, 'email'), password: value(form, 'password') });
    });
    if (done) onDone();
  }

  return (
    <form method="post" onSubmit={submit} className="grid gap-4">
      <Field name="email" type="email" label={t.auth.email} autoComplete="email" required />
      <Field
        name="password"
        type="password"
        label={t.auth.password}
        autoComplete="current-password"
        required
      />
      <ErrorText error={error} />
      <Button type="submit" disabled={busy}>
        {t.auth.signIn}
      </Button>
    </form>
  );
}
