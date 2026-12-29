import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useRouter,
} from '@tanstack/react-router';
import { type ReactNode, useEffect } from 'react';
import { AuthLayout } from '@/features/auth/layout';
import { I18nProvider, useI18n } from '@/i18n';
import { markNavigation } from '@/lib/navigation';
import { themeScript } from '@/lib/theme';
import styles from '../styles.css?url';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'DataPilot' },
    ],
    links: [{ rel: 'stylesheet', href: styles }],
    scripts: [{ children: themeScript }],
  }),
  // Every screen needs the browser's session and settings, so none is rendered on the server.
  ssr: false,
  shellComponent: Shell,
  component: Root,
  notFoundComponent: () => (
    <I18nProvider>
      <PageNotFound />
    </I18nProvider>
  ),
});

function Root() {
  const router = useRouter();
  useEffect(
    () =>
      router.subscribe('onBeforeNavigate', (event) => {
        if (event.pathChanged) markNavigation();
      }),
    [router],
  );
  return (
    <I18nProvider>
      <Outlet />
    </I18nProvider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    // The language and theme are set in the browser, before and after hydration.
    <html lang="th" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function PageNotFound() {
  const { t } = useI18n();
  return (
    <AuthLayout title={t.app.pageNotFound}>
      <Link to="/" className="flex min-h-11 items-center text-primary underline">
        {t.app.backHome}
      </Link>
    </AuthLayout>
  );
}
