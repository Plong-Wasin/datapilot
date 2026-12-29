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
  return { organizationId, workspaceId, spend };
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
const see = (text: string | RegExp) => screen.findAllByText(text, {}, { timeout: 5000 });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const section = (title: string) =>
  within(screen.getByRole('heading', { name: title }).closest('section') as HTMLElement);

test('tokens only, then a price entered on screen makes an estimate that names it', async () => {
  const at = await organization();
  await at.spend('m1');
  show(at.organizationId);
  await see(/No price entered/);
  press('Set price for m1');
  type('Input, per million tokens', '3');
  type('Output, per million tokens', '15');
  type('Currency', 'usd');
  press('Save price');
  await see(/Estimate US\$10\.50/);
  await see(/US\$3\.00 input and US\$15\.00 output per million tokens/);
  press('Change price for m1');
  press('Remove price');
  press('Remove this price');
  await see(/No price entered/);
});

test('two currencies are shown apart', async () => {
  const at = await organization();
  await at.spend('m1');
  await at.spend('m2');
  const { client, call } = await import('../../lib/api');
  for (const [model, currency] of [
    ['m1', 'USD'],
    ['m2', 'THB'],
  ] as const) {
    await call(
      client.api.organizations({ organizationId: at.organizationId }).usage.prices.put({
        provider: 'anthropic',
        model,
        inputPerMillion: 1,
        outputPerMillion: 2,
        currency,
      }),
    );
  }
  show(at.organizationId);
  await see(/THB/);
  const totals = section('Total');
  expect(totals.getByText(/Estimate US\$2\.00/)).toBeTruthy();
  expect(totals.getByText(/Estimate THB.2\.00/)).toBeTruthy();
  expect(screen.queryByText(/4\.00/)).toBeNull();
});

test('another month is chosen; a workspace shows prices without a way to change them', async () => {
  const at = await organization();
  await at.spend('old', '2026-01');
  await at.spend('new');
  show(at.organizationId, at.workspaceId);
  await see(/new/);
  expect(screen.queryByRole('button', { name: /price/i })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'By workspace' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-01' } });
  await waitFor(() => expect(section('By model').getByText(/old/)).toBeTruthy(), {
    timeout: 5000,
  });
});
