import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { signIn, signUp } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { emailRule, nameRule, newPasswordRule, requiredRule } from '@/lib/validate';

type Props = {
  onDone: () => void;
  /** The invited address: filled in and fixed. */
  email?: string;
};

export function SignUpForm({ onDone, email }: Props) {
  const { t } = useI18n();
  const { busy, errors, formError, submit } = useForm(
    { name: nameRule, email: emailRule, password: newPasswordRule },
    {
      NAME_REQUIRED: 'name',
      NAME_TOO_LONG: 'name',
      INVALID_EMAIL: 'email',
      USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'email',
      PASSWORD_TOO_SHORT: 'password',
      PASSWORD_TOO_LONG: 'password',
    },
  );

  return (
    <form
      method="post"
      noValidate
      onSubmit={async (event) => {
        if (await submit(event, async (values) => void (await signUp(values)))) onDone();
      }}
      className="grid gap-4"
    >
      <Field name="name" label={t.auth.name} autoComplete="name" required error={errors.name} />
      <Field
        name="email"
        type="email"
        label={t.auth.email}
        autoComplete="email"
        required
        error={errors.email}
        defaultValue={email}
        readOnly={email !== undefined}
        hint={email === undefined ? undefined : t.invitations.emailLocked}
      />
      <Field
        name="password"
        type="password"
        label={t.auth.password}
        hint={errors.password ? undefined : t.auth.passwordHint}
        autoComplete="new-password"
        required
        error={errors.password}
      />
      <ErrorText error={formError} />
      <Button type="submit" disabled={busy}>
        {t.auth.signUp}
      </Button>
    </form>
  );
}

export function SignInForm({ onDone, email }: Props) {
  const { t } = useI18n();
  const { busy, errors, formError, submit } = useForm({
    email: emailRule,
    password: requiredRule,
  });

  return (
    <form
      method="post"
      noValidate
      onSubmit={async (event) => {
        if (await submit(event, async (values) => void (await signIn(values)))) onDone();
      }}
      className="grid gap-4"
    >
      <Field
        name="email"
        type="email"
        label={t.auth.email}
        autoComplete="email"
        required
        error={errors.email}
        defaultValue={email}
        readOnly={email !== undefined}
        hint={email === undefined ? undefined : t.invitations.emailLocked}
      />
      <Field
        name="password"
        type="password"
        label={t.auth.password}
        autoComplete="current-password"
        required
        error={errors.password}
      />
      <ErrorText error={formError} />
      <Button type="submit" disabled={busy}>
        {t.auth.signIn}
      </Button>
    </form>
  );
}
