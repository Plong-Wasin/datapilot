import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { SignInForm } from '@/features/auth/forms';
import { AuthLayout } from '@/features/auth/layout';
import { useI18n } from '@/i18n';

export const Route = createFileRoute('/sign-in')({ component: SignIn });

function SignIn() {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <AuthLayout title={t.auth.signInTitle}>
      <SignInForm onDone={() => void navigate({ to: '/' })} />
      <Link to="/sign-up" className="flex min-h-11 items-center text-primary underline">
        {t.auth.toSignUp}
      </Link>
    </AuthLayout>
  );
}
