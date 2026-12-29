import { createFileRoute, Link, useRouter } from '@tanstack/react-router';
import { SignUpForm } from '@/features/auth/forms';
import { AuthLayout } from '@/features/auth/layout';
import { SignedOutOnly } from '@/features/auth/signed-out-only';
import { useI18n } from '@/i18n';
import { safeNext } from '@/lib/navigation';

export const Route = createFileRoute('/sign-up')({
  validateSearch: (search: Record<string, unknown>): { next?: string } => ({
    next: safeNext(search.next),
  }),
  component: SignUp,
});

function SignUp() {
  const { t } = useI18n();
  const router = useRouter();
  const { next } = Route.useSearch();
  const target = safeNext(next) ?? '/';
  return (
    <SignedOutOnly next={target}>
      <AuthLayout title={t.auth.signUpTitle}>
        <SignUpForm onDone={() => router.history.push(target)} />
        <Link
          to="/sign-in"
          search={{ next }}
          className="flex min-h-11 items-center text-primary underline"
        >
          {t.auth.toSignIn}
        </Link>
      </AuthLayout>
    </SignedOutOnly>
  );
}
