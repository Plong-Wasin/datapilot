import { Link, useNavigate } from '@tanstack/react-router';
import { Database, LayoutGrid, LogOut, Plus, Settings, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Preferences } from '@/components/preferences';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/field';
import { sourceAccess } from '@/features/data-sources/access';
import { useI18n } from '@/i18n';
import { signOut } from '@/lib/api';
import { isOrganizationAdmin, type OrganizationState } from './organization-context';

const item =
  'flex min-h-11 items-center gap-3 rounded-md px-3 text-sidebar-foreground hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-semibold';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <h2 className="px-3 text-sm text-sidebar-muted">{title}</h2>
      {children}
    </div>
  );
}

export function Sidebar({
  state,
  onNavigate,
}: {
  state: OrganizationState;
  onNavigate: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organization, organizations, workspaces, workspace, user } = state;
  const organizationId = organization.id;
  const admin = isOrganizationAdmin(organization.role);
  const exact = { exact: true };

  return (
    <div className="flex min-h-full flex-col gap-6 p-4">
      <p className="px-3 text-xl font-semibold">DataPilot</p>

      {/* Where you are, drawn as a child joined to its parent. */}
      <div className="grid gap-2 text-foreground">
        <Select
          label={t.nav.organization}
          hideLabel
          value={organizationId}
          onChange={(event) => {
            onNavigate();
            void navigate({
              to: '/o/$organizationId',
              params: { organizationId: event.target.value },
            });
          }}
        >
          {organizations.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </Select>
        <div className="relative pl-7">
          <span
            aria-hidden
            className="absolute top-[-0.5rem] left-3 h-[calc(50%+0.5rem)] w-3 rounded-bl-md border-b-2 border-l-2 border-sidebar-muted"
          />
          <Select
            label={t.nav.workspace}
            hideLabel
            value={workspace?.id ?? ''}
            disabled={workspaces.length === 0}
            onChange={(event) => {
              onNavigate();
              void navigate({
                to: '/o/$organizationId/w/$workspaceId',
                params: { organizationId, workspaceId: event.target.value },
              });
            }}
          >
            <option value="" disabled>
              {t.nav.noWorkspace}
            </option>
            {workspaces.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter on a link inside fires click too. */}
      <nav aria-label={t.nav.main} className="grid gap-6" onClick={onNavigate}>
        {workspace ? (
          <Group title={t.nav.workspace}>
            <Link
              to="/o/$organizationId/w/$workspaceId"
              params={{ organizationId, workspaceId: workspace.id }}
              activeOptions={exact}
              className={item}
            >
              <LayoutGrid aria-hidden className="size-5" />
              {t.nav.overview}
            </Link>
            {sourceAccess(organization.role, workspace.role).query ? (
              <Link
                to="/o/$organizationId/w/$workspaceId/data-sources"
                params={{ organizationId, workspaceId: workspace.id }}
                className={item}
              >
                <Database aria-hidden className="size-5" />
                {t.dataSources.title}
              </Link>
            ) : null}
            {workspace.manage ? (
              <>
                <Link
                  to="/o/$organizationId/w/$workspaceId/members"
                  params={{ organizationId, workspaceId: workspace.id }}
                  className={item}
                >
                  <Users aria-hidden className="size-5" />
                  {t.nav.members}
                </Link>
                <Link
                  to="/o/$organizationId/w/$workspaceId/settings"
                  params={{ organizationId, workspaceId: workspace.id }}
                  className={item}
                >
                  <Settings aria-hidden className="size-5" />
                  {t.nav.settings}
                </Link>
              </>
            ) : null}
          </Group>
        ) : null}
        <Group title={t.nav.organization}>
          <Link
            to="/o/$organizationId"
            params={{ organizationId }}
            activeOptions={exact}
            className={item}
          >
            <LayoutGrid aria-hidden className="size-5" />
            {t.nav.workspaces}
          </Link>
          {admin ? (
            <Link to="/o/$organizationId/members" params={{ organizationId }} className={item}>
              <Users aria-hidden className="size-5" />
              {t.nav.members}
            </Link>
          ) : null}
          <Link to="/o/$organizationId/settings" params={{ organizationId }} className={item}>
            <Settings aria-hidden className="size-5" />
            {t.nav.settings}
          </Link>
          <Link to="/organizations/new" className={item}>
            <Plus aria-hidden className="size-5" />
            {t.nav.newOrganization}
          </Link>
        </Group>
      </nav>

      <div className="mt-auto grid gap-3">
        <p className="px-3 text-sm break-all text-sidebar-muted">
          {user.name}
          <br />
          {user.email}
        </p>
        <Preferences />
        <Button
          variant="ghost"
          className="justify-start px-3 text-sidebar-foreground hover:bg-sidebar-accent"
          onClick={() => void signOut().then(() => window.location.assign('/sign-in'))}
        >
          <LogOut aria-hidden />
          {t.auth.signOut}
        </Button>
      </div>
    </div>
  );
}
