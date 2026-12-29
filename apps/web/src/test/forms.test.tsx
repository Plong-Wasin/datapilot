// Each form against the real API: what it sends, and what it shows when the server refuses.
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test';
import {
  addWorkspaceMember,
  createOrganization,
  createWorkspace,
  listMembers,
  listOrganizations,
  listWorkspaceMembers,
  listWorkspaces,
  loadActor,
  updateWorkspace,
} from '@datapilot/core';
import { unique } from '@datapilot/db/testing';
import type { ReactNode } from 'react';
import { SignInForm, SignUpForm } from '../features/auth/forms';
import { InviteForm } from '../features/invitations/invite';
import { OrganizationMemberList } from '../features/members/organization-members';
import { WorkspaceMemberList } from '../features/members/workspace-members';
import { CreateOrganizationForm } from '../features/organizations/forms';
import { CreateWorkspaceForm, TimeZoneForm } from '../features/workspaces/forms';
import { I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import { PASSWORD, startApi } from './api';
import { cleanup, fireEvent, render, screen, waitFor } from './dom';

let api: Awaited<ReturnType<typeof startApi>>;

beforeAll(async () => {
  api = await startApi();
});
afterEach(cleanup);
afterAll(() => api?.stop());

const show = (node: ReactNode) => render(<I18nProvider initial="en">{node}</I18nProvider>);

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

const refusal = async () => (await screen.findByRole('alert')).textContent;

/** An owner with an organization, signed in. */
async function organization() {
  const owner = await api.signIn('Owner');
  const { id } = await createOrganization(api.database.db, owner.userId, { name: 'Acme' });
  const actor = () => loadActor(api.database.db, owner.userId, id);
  return { owner, id, actor };
}

describe('sign up', () => {
  const fillIn = (email: string) => {
    type(en.auth.name, 'Somchai');
    type(en.auth.email, email);
    type(en.auth.password, PASSWORD);
    press(en.auth.signUp);
  };

  test('creates the account', async () => {
    api.as(null);
    const done = mock();
    show(<SignUpForm onDone={done} />);
    fillIn(`${unique('new')}@test.local`);
    await waitFor(() => expect(done).toHaveBeenCalled());
  });

  test('shows the refusal for an email already taken', async () => {
    const { email } = await api.signIn();
    api.as(null);
    const done = mock();
    show(<SignUpForm onDone={done} />);
    fillIn(email);
    expect(await refusal()).toBe(en.errors.USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL);
    expect(done).not.toHaveBeenCalled();
  });
});

describe('sign in', () => {
  const fillIn = (email: string, password: string) => {
    type(en.auth.email, email);
    type(en.auth.password, password);
    press(en.auth.signIn);
  };

  test('signs in, and shows the refusal for a wrong password', async () => {
    const { email } = await api.signIn();
    api.as(null);
    const done = mock();
    show(<SignInForm onDone={done} />);
    fillIn(email, 'not-the-password');
    expect(await refusal()).toBe(en.errors.INVALID_EMAIL_OR_PASSWORD);
    expect(done).not.toHaveBeenCalled();
    fillIn(email, PASSWORD);
    await waitFor(() => expect(done).toHaveBeenCalled());
  });
});

describe('create organization', () => {
  test('creates it', async () => {
    const person = await api.signIn();
    const created = mock();
    show(<CreateOrganizationForm onCreated={created} />);
    type(en.organizations.name, 'Acme');
    press(en.organizations.create);
    await waitFor(() => expect(created).toHaveBeenCalled());
    const [found] = await listOrganizations(api.database.db, person.userId);
    expect(created.mock.calls[0]).toEqual([found?.id, expect.any(String)]);
  });

  test('shows the refusal to someone signed out', async () => {
    api.as(null);
    const created = mock();
    show(<CreateOrganizationForm onCreated={created} />);
    type(en.organizations.name, 'Acme');
    press(en.organizations.create);
    expect(await refusal()).toBe(en.errors.UNAUTHENTICATED);
    expect(created).not.toHaveBeenCalled();
  });
});

describe('create workspace', () => {
  const fillIn = () => {
    type(en.workspaces.name, 'Sales');
    press(en.workspaces.create);
  };

  test('creates it, in the time zone of the browser', async () => {
    const { id, actor } = await organization();
    const created = mock();
    const zone = process.env.TZ;
    process.env.TZ = 'Asia/Bangkok';
    try {
      show(<CreateWorkspaceForm organizationId={id} onCreated={created} />);
      fillIn();
      await waitFor(() => expect(created).toHaveBeenCalled());
    } finally {
      process.env.TZ = zone ?? 'UTC';
    }
    const found = await listWorkspaces(api.database.db, await actor());
    expect(found).toMatchObject([{ name: 'Sales', timeZone: 'Asia/Bangkok' }]);
  });

  test('shows the refusal to someone outside the organization', async () => {
    const { id } = await organization();
    await api.signIn('Outsider');
    const created = mock();
    show(<CreateWorkspaceForm organizationId={id} onCreated={created} />);
    fillIn();
    expect(await refusal()).toBe(en.errors.NOT_FOUND);
    expect(created).not.toHaveBeenCalled();
  });
});

describe('time zone', () => {
  test('saves the zone chosen', async () => {
    const { actor } = await organization();
    const workspace = await createWorkspace(api.database.db, await actor(), { name: 'Sales' });
    const save = async (timeZone: string) =>
      updateWorkspace(api.database.db, await actor(), workspace.id, { timeZone });
    show(<TimeZoneForm timeZone="UTC" onSave={save} />);
    type(en.workspaces.timeZone, 'Asia/Bangkok');
    expect(screen.getByRole('option', { name: 'Asia/Bangkok (GMT+07:00)' })).toBeTruthy();
    press(en.workspaces.saveTimeZone);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(en.app.saved));
    const [found] = await listWorkspaces(api.database.db, await actor());
    expect(found?.timeZone).toBe('Asia/Bangkok');
  });
});

describe('invite', () => {
  const invite = (email: string) => {
    type(en.invitations.email, email);
    press(en.invitations.send);
  };

  test('shows the link and says who can use it', async () => {
    const { id } = await organization();
    show(<InviteForm organizationId={id} actorRole="owner" workspaces={[]} onInvited={() => {}} />);
    invite(`${unique('guest')}@test.local`);
    const link = (await screen.findByLabelText(en.invitations.link)) as HTMLInputElement;
    expect(link.value).toStartWith('http://app.test/invitations/accept#token=');
    expect(screen.getByText(en.invitations.linkWarning)).toBeTruthy();
  });

  test('shows the refusal for someone already a member', async () => {
    const { id, owner } = await organization();
    show(<InviteForm organizationId={id} actorRole="owner" workspaces={[]} onInvited={() => {}} />);
    invite(owner.email);
    expect(await refusal()).toBe(en.errors.ALREADY_MEMBER);
  });
});

describe('change role', () => {
  test('keeps the old role and says why when the last owner is demoted', async () => {
    const { id, owner, actor } = await organization();
    const [me] = await listMembers(api.database.db, await actor());
    if (!me) throw new Error('no owner');
    // What a screen loaded while there were two owners still shows.
    const gone = { ...me, id: crypto.randomUUID(), name: 'Gone', email: 'gone@test.local' };
    show(
      <OrganizationMemberList
        organizationId={id}
        actorRole="owner"
        selfEmail={owner.email}
        members={[me, gone]}
        onChanged={() => {}}
      />,
    );
    const select = screen.getByLabelText('Role of Owner') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'member' } });
    expect(await refusal()).toBe(en.errors.LAST_OWNER);
    await waitFor(() => expect(select.value).toBe('owner'));
  });

  test('offers the only owner no role to choose, and says why', async () => {
    const { id, owner, actor } = await organization();
    show(
      <OrganizationMemberList
        organizationId={id}
        actorRole="owner"
        selfEmail={owner.email}
        members={await listMembers(api.database.db, await actor())}
        onChanged={() => {}}
      />,
    );
    expect(screen.queryByLabelText('Role of Owner')).toBeNull();
    expect(screen.getByText(en.members.onlyOwner)).toBeTruthy();
  });

  test('saves a workspace role, and shows the refusal once access is gone', async () => {
    const { id, owner, actor } = await organization();
    const workspace = await createWorkspace(api.database.db, await actor(), { name: 'Sales' });
    const { memberId } = await actor();
    await addWorkspaceMember(api.database.db, await actor(), workspace.id, {
      memberId,
      role: 'viewer',
    });
    const members = await listWorkspaceMembers(api.database.db, await actor(), workspace.id);
    const changed = mock();
    show(
      <WorkspaceMemberList
        organizationId={id}
        workspaceId={workspace.id}
        selfEmail={owner.email}
        members={members}
        onChanged={changed}
      />,
    );
    const select = screen.getByLabelText('Role of Owner');
    fireEvent.change(select, { target: { value: 'analyst' } });
    await waitFor(() => expect(changed).toHaveBeenCalled());
    const after = await listWorkspaceMembers(api.database.db, await actor(), workspace.id);
    expect(after[0]?.role).toBe('analyst');

    await api.signIn('Outsider');
    fireEvent.change(select, { target: { value: 'admin' } });
    expect(await refusal()).toBe(en.errors.NOT_FOUND);
  });
});
