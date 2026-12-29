import { Link, useNavigate } from '@tanstack/react-router';
import {
  Bookmark,
  BookOpen,
  ChartColumn,
  Cpu,
  Database,
  LayoutGrid,
  LogOut,
  MessagesSquare,
  Plus,
  Settings,
  Users,
} from 'lucide-react';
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
    <div className="flex h-full flex-col">
      <div className="grid shrink-0 grid-cols-[minmax(0,1fr)] gap-4 p-4">
        <p className="px-3 text-xl font-semibold">DataPilot</p>

        {/* Where you are, drawn as a child joined to its parent. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 text-foreground">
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
      </div>

      {/* Only the navigation scrolls: the account stays on screen. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter on a link inside fires click too. */}
      <nav
        aria-label={t.nav.main}
        className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto px-4 pb-4"
        onClick={onNavigate}
      >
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
            {/* A viewer keeps the link: the screen says why they cannot ask. */}
            <Link
              to="/o/$organizationId/w/$workspaceId/conversations"
              params={{ organizationId, workspaceId: workspace.id }}
              className={item}
            >
              <MessagesSquare aria-hidden className="size-5" />
              {t.conversations.title}
            </Link>
            {workspace.role || organization.role === 'owner' ? (
              <Link
                to="/o/$organizationId/w/$workspaceId/knowledge"
                params={{ organizationId, workspaceId: workspace.id }}
                className={item}
              >
                <BookOpen aria-hidden className="size-5" />
                {t.knowledge.title}
              </Link>
            ) : null}
            {workspace.role || organization.role === 'owner' ? (
              <Link
                to="/o/$organizationId/w/$workspaceId/reports"
                params={{ organizationId, workspaceId: workspace.id }}
                className={item}
              >
                <Bookmark aria-hidden className="size-5" />
                {t.reports.title}
              </Link>
            ) : null}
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
            {workspace.role || workspace.manage ? (
              <Link
                to="/o/$organizationId/w/$workspaceId/models"
                params={{ organizationId, workspaceId: workspace.id }}
                className={item}
              >
                <Cpu aria-hidden className="size-5" />
                {t.models.workspaceTitle}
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
                  {t.members.workspaceTitle}
                </Link>
                <Link
                  to="/o/$organizationId/w/$workspaceId/settings"
                  params={{ organizationId, workspaceId: workspace.id }}
                  className={item}
                >
                  <Settings aria-hidden className="size-5" />
                  {t.workspaces.settingsTitle}
                </Link>
                <Link
                  to="/o/$organizationId/w/$workspaceId/usage"
                  params={{ organizationId, workspaceId: workspace.id }}
                  className={item}
                >
                  <ChartColumn aria-hidden className="size-5" />
                  {t.usage.title}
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
              {t.members.title}
            </Link>
          ) : null}
          {admin ? (
            <Link to="/o/$organizationId/knowledge" params={{ organizationId }} className={item}>
              <BookOpen aria-hidden className="size-5" />
              {t.knowledge.organizationTitle}
            </Link>
          ) : null}
          {admin ? (
            <Link to="/o/$organizationId/models" params={{ organizationId }} className={item}>
              <Cpu aria-hidden className="size-5" />
              {t.models.organizationTitle}
            </Link>
          ) : null}
          {admin ? (
            <Link to="/o/$organizationId/usage" params={{ organizationId }} className={item}>
              <ChartColumn aria-hidden className="size-5" />
              {t.usage.title}
            </Link>
          ) : null}
          <Link to="/o/$organizationId/settings" params={{ organizationId }} className={item}>
            <Settings aria-hidden className="size-5" />
            {t.organizations.settingsTitle}
          </Link>
          <Link to="/organizations/new" className={item}>
            <Plus aria-hidden className="size-5" />
            {t.nav.newOrganization}
          </Link>
        </Group>
      </nav>

      <div className="grid shrink-0 grid-cols-[minmax(0,1fr)] gap-2 border-t border-sidebar-border px-4 py-3">
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 px-3 text-sm text-sidebar-muted">
            {/* Cut off when long: the whole text is in the tooltip and read in full. */}
            <span className="block truncate" title={user.name}>
              {user.name}
            </span>
            <span className="block truncate" title={user.email}>
              {user.email}
            </span>
          </p>
          <Button
            variant="ghost"
            className="shrink-0 px-0 text-sidebar-foreground hover:bg-sidebar-accent"
            aria-label={t.auth.signOut}
            title={t.auth.signOut}
            onClick={() => void signOut().then(() => window.location.assign('/sign-in'))}
          >
            <LogOut aria-hidden />
          </Button>
        </div>
        <Preferences compact />
      </div>
    </div>
  );
}
