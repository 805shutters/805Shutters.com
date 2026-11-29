import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadOutstandingPaymentLinks } from './load-outstanding-payment-links';
const mocks = vi.hoisted(() => ({ config: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), order: vi.fn(), limit: vi.fn() }));
vi.mock('@/lib/finance/stripe', () => ({ stripeConfig: mocks.config }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.config.mockReturnValue({ account: 'acct_fixture', livemode: true });
  const query = { select: mocks.select, eq: mocks.eq, order: mocks.order, limit: mocks.limit };
  mocks.from.mockReturnValue(query); mocks.select.mockReturnValue(query); mocks.eq.mockReturnValue(query); mocks.order.mockReturnValue(query);
  mocks.limit.mockResolvedValue({ data: [], error: null });
});
const db = { from: mocks.from } as unknown as SupabaseClient;
it('scopes recorded checkout and nested delivery evidence to the configured account and mode', async () => {
  expect(await loadOutstandingPaymentLinks(db, [])).toEqual({ links: [], limited: false });
  expect(mocks.from).toHaveBeenCalledWith('crm_stripe_requests');
  expect(mocks.eq.mock.calls).toEqual([['account_id', 'acct_fixture'], ['livemode', true]]);
  expect(mocks.select).toHaveBeenCalledWith(expect.stringContaining('crm_stripe_deliveries(channel,status,created_at)'));
  expect(mocks.select.mock.calls[0][0]).not.toMatch(/url|recipient|secret|result|session_id/);
  expect(mocks.limit).toHaveBeenCalledWith(1000);
});
it('fails explicitly when the read fails instead of reporting no unpaid links', async () => {
  mocks.limit.mockResolvedValue({ data: null, error: { message: 'unavailable' } });
  await expect(loadOutstandingPaymentLinks(db, [])).rejects.toThrow('could not be loaded');
});
it('refuses to mix requests across an unconfigured account or environment', async () => {
  mocks.config.mockImplementation(() => { throw new Error('configuration unavailable'); });
  await expect(loadOutstandingPaymentLinks(db, [])).rejects.toThrow('configuration unavailable');
  expect(mocks.from).not.toHaveBeenCalled();
});
