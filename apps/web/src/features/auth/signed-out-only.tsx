import { useRouter } from '@tanstack/react-router';
import { type ReactNode, useEffect } from 'react';
import { LoadFailure, Loading } from '@/components/ui/states';
import { getSession } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

/** Someone already signed in goes on their way instead of seeing these forms. */
export function SignedOutOnly({ next, children }: { next: string; children: ReactNode }) {
  const router = useRouter();
  const session = useLoad('session', getSession);
  const signedIn = Boolean(session.data);

  useEffect(() => {
    if (signedIn) router.history.replace(next);
  }, [signedIn, next, router]);

  if (session.error) return <LoadFailure error={session.error} onRetry={session.reload} />;
  if (session.loading || signedIn) return <Loading />;
  return children;
}
