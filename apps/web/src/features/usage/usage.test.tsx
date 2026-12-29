// The usage screen against the real API.
import '../../test/dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { createOrganization, createWorkspace, loadActor, recordUsage } from '@datapilot/core';
import { I18nProvider } from '../../i18n';
import { startApi } from '../../test/api';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../../test/dom';
import { UsageScreen } from './screen';

let api: Awaited<ReturnType<typeof startApi>>;
beforeAll(async () => {
  api = await startApi();
}, 60_000);
afterEach(cleanup);
afterAll(() => api?.stop(), 60_000);

async function organization() {
  const owner = await api.signIn('Ada');
  const { db } = api.database;
  const { id: organizationId } = await createOrganization(db, owner.userId, { name: 'Acme' });
  const actor = await loadActor(db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, actor, { name: 'Sales' });
  const spend = (model: string, month = '2026-03') =>
    recordUsage(db, {
      organizationId,
      workspaceId,
      userId: owner.userId,
      kind: 'run',
      sourceId: crypto.randomUUID(),
      provider: 'anthropic',
      model,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      at: new Date(`${month}-10T00:00:00Z`),
    });
  return { organizationId, workspaceId, spend, owner };
}

const show = (organizationId: string, workspaceId?: string) =>
  render(
    <I18nProvider initial="en">
      <UsageScreen
        organizationId={organizationId}
        workspaceId={workspaceId}
        allowed
        canPrice={!workspaceId}
      />
    </I18nProvider>,
  );
/** A price entered as the screen would send it. */
async function priced(organizationId: string, model: string, currency: string, per = 1) {
  const { client, call } = await import('../../lib/api');
  await call(
    client.api.organizations({ organizationId }).usage.prices.put({
      provider: 'anthropic',
      model,
      inputPerMillion: per,
      outputPerMillion: per * 2,
      currency,
    }),
  );
}
const buttons = (name: string | RegExp) => screen.queryAllByRole('button', { name });
const see = (text: string | RegExp) => screen.findAllByText(text, {}, { timeout: 5000 });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
// The last one: a price is also offered from the total and from a model's row, above the list.
const press = (name: string) =>
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1) as HTMLElement);
const section = (title: string) =>
  within(screen.getByRole('heading', { name: title }).closest('section') as HTMLElement);

test('tokens only, then a price entered on screen makes an estimate that names it', async () => {
  const at = await organization();
  await at.spend('m1');
  show(at.organizationId);
  await see(/No price entered/);
  press('Set price for m1');
  type('Price for text sent to the AI (per million tokens)', '3');
  type('Price for text the AI writes (per million tokens)', '15');
  type('Currency', 'USD');
  press('Save price');
  await see(/US\$10\.50/);
  await see(/US\$3\.00 input and US\$15\.00 output per million tokens/);
  press('Change price for m1');
  press('Remove price');
  press('Remove this price');
  await see(/No price entered/);
});

test('the cost is read first, one line for each currency, said not to be converted', async () => {
  const at = await organization();
  await at.spend('m1');
  await at.spend('m2');
  await priced(at.organizationId, 'm1', 'USD');
  await priced(at.organizationId, 'm2', 'THB');
  show(at.organizationId);
  await see(/THB/);
  const headings = screen.getAllByRole('heading', { level: 2 }).map((each) => each.textContent);
  expect(headings[0]).toBe('Estimated cost');
  const totals = section('Estimated cost');
  expect(totals.getByText(/^US\$2\.00$/)).toBeTruthy();
  expect(totals.getByText(/^THB.2\.00$/)).toBeTruthy();
  expect(totals.getByText('Different currencies, not converted.')).toBeTruthy();
  expect(screen.queryByText(/4\.00/)).toBeNull();
});

test('a cost under a hundredth is said as less than it', async () => {
  const at = await organization();
  await at.spend('m1');
  await priced(at.organizationId, 'm1', 'USD', 0.000_1);
  show(at.organizationId);
  await see(/US\$/);
  expect(section('Estimated cost').getByText('Less than US$0.01')).toBeTruthy();
});

test('the price of a model is reached from the total that lacks it, and from its row', async () => {
  const at = await organization();
  await at.spend('m1');
  await at.spend('m2');
  await priced(at.organizationId, 'm1', 'USD');
  show(at.organizationId);
  await see('m2 has no price, so this total is incomplete.');
  fireEvent.click(section('Estimated cost').getByRole('button', { name: 'Set price for m2' }));
  const form = screen.getByRole('form', { name: 'Set price for m2' });
  expect(document.activeElement).toBe(within(form).getByLabelText(/text sent to the AI/));
  fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
  fireEvent.click(section('By model').getByRole('button', { name: 'Set price for m2' }));
  expect(screen.getByRole('form', { name: 'Set price for m2' })).toBeTruthy();
});

test('tokens of a model nobody knows are said to be missing from the total', async () => {
  const at = await organization();
  await at.spend('m1');
  await at.spend('');
  await priced(at.organizationId, 'm1', 'USD');
  show(at.organizationId);
  await see('US$2.00');
  expect(section('Estimated cost').getByText(/^1,500,000 tokens have no price/)).toBeTruthy();
});

test('the currency is chosen from a list that starts with baht and dollars', async () => {
  const at = await organization();
  await at.spend('m1');
  show(at.organizationId);
  await see(/No price entered/);
  press('Set price for m1');
  const options = within(screen.getByLabelText('Currency') as HTMLElement).getAllByRole('option');
  expect(options.slice(0, 2).map((each) => each.getAttribute('value'))).toEqual(['THB', 'USD']);
  expect(options.map((each) => each.textContent)).toContain('JPY · Japanese Yen');
  expect(options.length).toBe(Intl.supportedValuesOf('currency').length);
});

test('the confirmation replaces the buttons of the form, and the old error goes', async () => {
  const at = await organization();
  await at.spend('m1');
  await priced(at.organizationId, 'm1', 'USD');
  show(at.organizationId);
  await see(/US\$/);
  press('Change price for m1');
  // Signed in as somebody else, the save is refused.
  await api.signIn('Mallory').then(api.as);
  press('Save price');
  await screen.findByRole('alert', {}, { timeout: 5000 });
  press('Remove price');
  expect(buttons('Save price')).toHaveLength(0);
  expect(buttons('Cancel')).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
  press('Cancel');
  expect(buttons('Save price')).toHaveLength(1);
  expect(document.activeElement?.textContent).toBe('Remove price');
});

test('a wide screen compares costs in a table, a phone reads a list', async () => {
  const at = await organization();
  await at.spend('m1');
  show(at.organizationId);
  await see(/No price entered/);
  const columns = section('By model').getAllByRole('columnheader');
  expect(columns.map((each) => each.textContent)).toEqual([
    'Model',
    'Sent to the AI',
    'Written by the AI',
    'Estimated cost',
  ]);
  cleanup();
  const wide = window.innerWidth;
  const { happyDOM: happy } = window as unknown as {
    happyDOM: { setViewport: (size: { width: number }) => void };
  };
  happy.setViewport({ width: 390 });
  try {
    show(at.organizationId);
    await see(/No price entered/);
    expect(screen.queryByRole('table')).toBeNull();
    expect(section('By model').getByRole('list')).toBeTruthy();
  } finally {
    happy.setViewport({ width: wide });
  }
});

test('another month is chosen; a workspace shows prices without a way to change them', async () => {
  const at = await organization();
  await at.spend('old', '2026-01');
  await at.spend('new');
  show(at.organizationId, at.workspaceId);
  await see(/new/);
  expect(screen.queryByRole('button', { name: /price/i })).toBeNull();
  expect((await see(/An organization owner or admin can set the price/)).length).toBeGreaterThan(0);
  expect(screen.queryByRole('heading', { name: 'By workspace' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-01' } });
  await waitFor(() => expect(section('By model').getByText(/old/)).toBeTruthy(), {
    timeout: 5000,
  });
});

test('model tests of the organization stand apart from work with no workspace, and runs are questions', async () => {
  const at = await organization();
  const owner = await api.signIn('Olan');
  const spent = (kind: 'run' | 'model_test' | 'discovery') =>
    recordUsage(api.database.db, {
      organizationId: at.organizationId,
      workspaceId: null,
      userId: owner.userId,
      kind,
      sourceId: crypto.randomUUID(),
      provider: 'anthropic',
      model: 'm1',
      inputTokens: 5,
      outputTokens: 5,
      at: new Date('2026-03-10T00:00:00Z'),
    });
  await at.spend('m1');
  await spent('run');
  await spent('model_test');
  await spent('discovery');
  api.as(at.owner);
  show(at.organizationId);
  await see('Organization settings');
  expect(section('By workspace').getByText('No workspace')).toBeTruthy();
  expect(
    section('Estimated cost').getByText(
      'Questions: 2 · Searches for definitions: 1 · Model tests: 1',
    ),
  ).toBeTruthy();
});
