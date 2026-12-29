import { createRootRoute, HeadContent, Link, Outlet, Scripts } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { I18nProvider, useI18n } from '@/i18n';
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
  component: () => (
    <I18nProvider>
      <Outlet />
    </I18nProvider>
  ),
  notFoundComponent: () => (
    <I18nProvider>
      <PageNotFound />
    </I18nProvider>
  ),
});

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
    <main className="grid justify-items-start gap-3 p-6">
      <h1 className="text-2xl font-semibold">{t.app.pageNotFound}</h1>
      <Link to="/" className="flex min-h-11 items-center text-primary underline">
        {t.app.backHome}
      </Link>
    </main>
  );
}
