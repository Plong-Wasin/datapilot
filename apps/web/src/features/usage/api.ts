import type { UsagePriceInput, UsagePriceKey } from '@datapilot/contracts';
import { call, client } from '@/lib/api';

const organizationApi = (organizationId: string) => client.api.organizations({ organizationId });

/** The organization's usage, or one workspace's when `workspaceId` is given. */
export const usage = (organizationId: string, workspaceId?: string, month?: string) => {
  const query = month ? { month } : {};
  const api = organizationApi(organizationId);
  return call(
    workspaceId ? api.workspaces({ workspaceId }).usage.get({ query }) : api.usage.get({ query }),
  );
};

export const savePrice = (organizationId: string, price: UsagePriceInput) =>
  call(organizationApi(organizationId).usage.prices.put(price));

export const removePrice = (organizationId: string, key: UsagePriceKey) =>
  call(organizationApi(organizationId).usage.prices.delete(key));

export type Usage = Awaited<ReturnType<typeof usage>>;
export type Model = Usage['models'][number];
export type Summed = Usage['totals'];
