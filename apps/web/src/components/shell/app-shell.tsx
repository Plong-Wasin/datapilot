import { Menu, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { focusHeading } from '@/lib/navigation';
import type { OrganizationState } from './organization-context';
import { Sidebar } from './sidebar';

/** A fixed sidebar on a desk, a drawer on a phone. */
export function AppShell({ state, children }: { state: OrganizationState; children: ReactNode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const chose = useRef(false);
  const close = () => {
    chose.current = open;
    setOpen(false);
  };

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[17rem_1fr]">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-surface focus:p-3"
      >
        {t.app.skipToContent}
      </a>
      <aside className="sticky top-0 hidden h-dvh overflow-y-auto bg-sidebar text-sidebar-foreground md:block">
        <Sidebar state={state} onNavigate={close} />
      </aside>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <header className="sticky top-0 z-10 flex items-center gap-2 bg-sidebar p-2 text-sidebar-foreground md:hidden">
          <Dialog.Trigger asChild>
            <Button variant="ghost" className="hover:bg-sidebar-accent" aria-label={t.app.openMenu}>
              <Menu aria-hidden />
            </Button>
          </Dialog.Trigger>
          <p className="min-w-0 truncate font-semibold">
            {state.workspace
              ? `${state.organization.name} / ${state.workspace.name}`
              : state.organization.name}
          </p>
        </header>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-20 bg-black/50" />
          <Dialog.Content
            aria-describedby={undefined}
            // After choosing a page the focus belongs to it, not to the menu button.
            onCloseAutoFocus={(event) => {
              if (!chose.current) return;
              chose.current = false;
              event.preventDefault();
              focusHeading();
            }}
            className="fixed inset-y-0 left-0 z-30 w-[min(20rem,100vw)] overflow-y-auto bg-sidebar text-sidebar-foreground data-[state=open]:animate-in data-[state=open]:slide-in-from-left"
          >
            <Dialog.Title className="sr-only">{t.nav.main}</Dialog.Title>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                className="absolute top-3 right-3 hover:bg-sidebar-accent"
                aria-label={t.app.closeMenu}
              >
                <X aria-hidden />
              </Button>
            </Dialog.Close>
            <Sidebar state={state} onNavigate={close} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <main id="content" className="min-w-0 p-4 md:p-10">
        {children}
      </main>
    </div>
  );
}
