import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { SignUpForm } from '@/features/auth/forms';
import { AuthLayout } from '@/features/auth/layout';
import { useI18n } from '@/i18n';

export const Route = createFileRoute('/sign-up')({ component: SignUp });

function SignUp() {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <AuthLayout title={t.auth.signUpTitle}>
      <SignUpForm onDone={() => void navigate({ to: '/' })} />
      <Link to="/sign-in" className="flex min-h-11 items-center text-primary underline">
        {t.auth.toSignIn}
      </Link>
    </AuthLayout>
  );
}
