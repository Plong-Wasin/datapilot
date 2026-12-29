// Field errors, confirmations and the invitation page, against the real API.
import './dom';
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test';
import {
  createInvitation,
  createOrganization,
  createWorkspace,
  listOrganizations,
  loadActor,
} from '@datapilot/core';
import { unique } from '@datapilot/db/testing';
import type { ReactNode } from 'react';
import { SignUpForm } from '../features/auth/forms';
import { AcceptInvitation } from '../features/invitations/accept';
import { InviteForm } from '../features/invitations/invite';
import { CreateOrganizationForm } from '../features/organizations/forms';
import { OrganizationSettings } from '../features/organizations/settings';
import { I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import { safeNext } from '../lib/navigation';
import { startApi } from './api';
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
const button = (name: string) => screen.queryByRole('button', { name });

/** What a screen reader is told about a field. */
function described(label: string) {
  const field = screen.getByLabelText(label);
  const ids = field.getAttribute('aria-describedby')?.split(' ') ?? [];
  return {
    invalid: field.getAttribute('aria-invalid'),
    text: ids.map((id) => document.getElementById(id)?.textContent).join(' '),
  };
}

describe('field errors', () => {
  test('name the reason beside the field, and do not cut pasted text', async () => {
    const created = mock();
    show(<CreateOrganizationForm onCreated={created} />);
    type(en.organizations.name, '   ');
    press(en.organizations.create);
    expect(described(en.organizations.name)).toEqual({ invalid: 'true', text: en.fields.blank });

    type(en.organizations.name, 'a'.repeat(101));
    press(en.organizations.create);
    expect(described(en.organizations.name).text).toBe('Use at most 100 characters.');
    const field = screen.getByLabelText(en.organizations.name) as HTMLInputElement;
    expect(field.value).toHaveLength(101);
    expect(field.hasAttribute('maxlength')).toBe(false);
    expect(created).not.toHaveBeenCalled();
  });

  test('tie a short password and a taken email to their fields', async () => {
    const { email } = await api.signIn();
    api.as(null);
    show(<SignUpForm onDone={() => {}} />);
    type(en.auth.name, 'Somchai');
    type(en.auth.email, email);
    type(en.auth.password, 'short');
    press(en.auth.signUp);
    expect(described(en.auth.password).text).toStartWith(en.fields.passwordShort);
    type(en.auth.password, 'correct-horse-battery');
    press(en.auth.signUp);
    await waitFor(() =>
      expect(described(en.auth.email)).toEqual({
        invalid: 'true',
        text: en.errors.USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL,
      }),
    );
  });
});

describe('deleting an organization', () => {
  async function settings() {
    const owner = await api.signIn('Owner');
    const { id } = await createOrganization(api.database.db, owner.userId, { name: 'Acme' });
    const actor = await loadActor(api.database.db, owner.userId, id);
    const gone = mock();
    show(
      <OrganizationSettings
        organization={{ id, name: 'Acme', role: 'owner' }}
        memberId={actor.memberId}
        contacts={[{ name: 'Owner', email: owner.email, role: 'owner' }]}
        onRenamed={() => {}}
        onGone={gone}
      />,
    );
    const exists = async () => (await listOrganizations(api.database.db, owner.userId)).length;
    return { gone, exists };
  }
  const focused = () => document.activeElement?.textContent;
  const confirm = 'Delete Acme permanently';

  test('starts on Cancel, closes on Escape and gives the focus back', async () => {
    await settings();
    press(en.organizations.delete);
    expect(focused()).toBe(en.app.cancel);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(button(confirm)).toBeNull();
    expect(focused()).toBe(en.organizations.delete);
  });

  test('needs the name typed, and Enter deletes nothing', async () => {
    const { gone, exists } = await settings();
    press(en.organizations.delete);
    expect(screen.getByRole('button', { name: confirm }).hasAttribute('disabled')).toBe(true);
    const field = screen.getByLabelText('Type Acme to confirm');
    expect(field.closest('form')).toBeNull();
    type('Type Acme to confirm', 'Acme');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await exists()).toBe(1);
    press(confirm);
    await waitFor(() => expect(gone).toHaveBeenCalled());
    expect(await exists()).toBe(0);
  });

  test('tells the only owner why they cannot leave', async () => {
    await settings();
    expect(button(en.organizations.leave)).toBeNull();
    expect(screen.getByText(en.organizations.onlyOwnerLeave)).toBeTruthy();
  });
});

describe('the invitation page', () => {
  async function invitation() {
    const { db } = api.database;
    const owner = await api.signIn('Ada');
    const { id } = await createOrganization(db, owner.userId, { name: 'Acme' });
    const actor = () => loadActor(db, owner.userId, id);
    const workspace = await createWorkspace(db, await actor(), { name: 'Sales' });
    const email = `${unique('guest')}@test.local`;
    const { token } = await createInvitation(db, await actor(), {
      email,
      role: 'member',
      workspace: { workspaceId: workspace.id, role: 'analyst' },
    });
    return { owner, email, token, id, workspace };
  }
  const page = (token: string, onAccepted = () => {}) =>
    show(<AcceptInvitation token={token} onAccepted={onAccepted} />);
  const summary = 'Ada invited you to Acme as Member.';

  test('says who invites to what, and fixes the invited email', async () => {
    const { token, email } = await invitation();
    api.as(null);
    page(token);
    expect(await screen.findByText(summary)).toBeTruthy();
    expect(screen.getByText('You will also join the workspace Sales as Analyst.')).toBeTruthy();
    const field = (await screen.findByLabelText(en.auth.email)) as HTMLInputElement;
    expect([field.value, field.readOnly]).toEqual([email, true]);
  });

  test('offers another account no Accept button', async () => {
    const { token, owner, email } = await invitation();
    api.as(owner);
    page(token);
    expect(
      await screen.findByText(
        `You are signed in as ${owner.email}. This invitation is for ${email}.`,
      ),
    ).toBeTruthy();
    expect(button(en.invitations.accept)).toBeNull();
    press(en.invitations.switchAccount);
    expect(await screen.findByLabelText(en.auth.email)).toBeTruthy();
  });

  test('says why a link may be invalid, and offers no Accept button', async () => {
    api.as(null);
    page('not-a-token');
    expect(await screen.findByText(en.invitations.invalidHelp)).toBeTruthy();
    expect(screen.getByText(en.invitations.invalidAsk)).toBeTruthy();
    expect(screen.getByRole('link', { name: en.app.backHome })).toBeTruthy();
    expect(button(en.invitations.accept)).toBeNull();
  });
});

describe('inviting', () => {
  test('preselects the only workspace and reports a replaced link', async () => {
    const owner = await api.signIn('Ada');
    const { id } = await createOrganization(api.database.db, owner.userId, { name: 'Acme' });
    const actor = await loadActor(api.database.db, owner.userId, id);
    const workspace = await createWorkspace(api.database.db, actor, { name: 'Sales' });
    show(
      <InviteForm
        organizationId={id}
        actorRole="owner"
        workspaces={[workspace]}
        onInvited={() => {}}
      />,
    );
    const chosen = screen.getByLabelText(en.invitations.workspace) as HTMLSelectElement;
    expect(chosen.value).toBe(workspace.id);
    const email = `${unique('guest')}@test.local`;
    type(en.invitations.email, email);
    press(en.invitations.send);
    await screen.findByLabelText(en.invitations.link);
    expect(screen.queryByText(en.invitations.replaced)).toBeNull();
    type(en.invitations.email, email);
    press(en.invitations.send);
    expect(await screen.findByText(en.invitations.replaced)).toBeTruthy();
  });
});

test('only a path on this origin is returned to after signing in', () => {
  expect(safeNext('/o/1/members?tab=a')).toBe('/o/1/members?tab=a');
  for (const value of [
    'https://evil.test',
    '//evil.test',
    '/\\evil.test',
    'javascript:alert(1)',
    'o/1',
    '/sign-in',
    undefined,
  ]) {
    expect(safeNext(value)).toBeUndefined();
  }
});
