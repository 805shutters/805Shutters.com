import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from './handler';
import { CrmAuthError } from '@/lib/crm/auth';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), links: vi.fn(), load: vi.fn(), queue: vi.fn(), select: vi.fn(), order: vi.fn(), limit: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/crm/auth', async original => ({ ...await original<typeof import('@/lib/crm/auth')>(), requireCrmUser: mocks.auth }));
vi.mock('@/lib/crm/load-outstanding-payment-links', () => ({ loadOutstandingPaymentLinks: mocks.links }));
vi.mock('@/lib/crm/backend', () => ({ loadCrmDashboardData: mocks.load }));
vi.mock('@/lib/crm/mobile-payment-queue', () => ({ buildMobilePaymentQueue: mocks.queue, filterMobilePaymentCustomers: (rows: unknown[]) => rows }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.links.mockResolvedValue({ links: [], limited: false });
  mocks.queue.mockReturnValue([{ id: 'customer' }]);
  mocks.from.mockReturnValue({ select: mocks.select });
  mocks.select.mockReturnValue({ order: mocks.order });
  mocks.order.mockReturnValue({ limit: mocks.limit });
  mocks.limit.mockResolvedValue({ data: [
    { idempotency_key: 'request-1', quote_id: 'quote', job_id: 'job', created_at: '2026-11-29T17:00:00Z', channel: 'email', payment_type: 'balance', recipient: 'customer@example.test', amount: '5600.00', status: 'accepted' },
    { idempotency_key: 'request-2', quote_id: 'quote', job_id: 'job', created_at: '2026-11-28T17:00:00Z', channel: 'text', payment_type: 'deposit', recipient: '+18055551234', amount: null, status: 'unknown' },
  ], error: null });
  mocks.auth.mockResolvedValue({ supabase: { from: mocks.from } });
});
it('returns only the bounded, masked send activity to authorized CRM staff', async () => {
  const response = await GET(new NextRequest('http://localhost/api/crm/mobile/customers?scope=all&includeActivity=true'));
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const data = await response.json();
  expect(data.activity).toEqual([
    { id: 'request-1', quoteId: 'quote', jobId: 'job', createdAt: '2026-11-29T17:00:00Z', channel: 'email', paymentType: 'balance', recipient: 'c•••@example.test', amount: 5600, status: 'accepted' },
    { id: 'request-2', quoteId: 'quote', jobId: 'job', createdAt: '2026-11-28T17:00:00Z', channel: 'text', paymentType: 'deposit', recipient: '•••-•••-1234', amount: null, status: 'unknown' },
  ]);
  expect(mocks.from).toHaveBeenCalledWith('crm_payment_link_send_requests');
  expect(mocks.limit).toHaveBeenCalledWith(500);
  expect(mocks.select.mock.calls[0][0]).not.toMatch(/url|provider_message_id|actor_email/);
});
it('keeps balances available with an explicit warning when activity cannot load', async () => {
  mocks.limit.mockResolvedValue({ data: null, error: { message: 'unavailable' } });
  const response = await GET(new NextRequest('http://localhost/api/crm/mobile/customers?includeActivity=true'));
  expect(await response.json()).toMatchObject({ results: [{ id: 'customer' }], activity: [], activityError: expect.stringContaining('could not be loaded') });
});
it('does not read the send audit unless requested', async () => {
  await GET(new NextRequest('http://localhost/api/crm/mobile/customers'));
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.links).not.toHaveBeenCalled();
});
it('rejects unauthenticated callers before querying customer or send data', async () => {
  mocks.auth.mockRejectedValue(new CrmAuthError(401, 'Authentication required'));
  const response = await GET(new NextRequest('http://localhost/api/crm/mobile/customers?includeActivity=true'));
  expect(response.status).toBe(401);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.links).not.toHaveBeenCalled();
});

it('shows an explicit error instead of a false empty outstanding list when checkout reads fail', async () => {
  mocks.links.mockRejectedValue(new Error('unavailable'));
  const response = await GET(new NextRequest('http://localhost/api/crm/mobile/customers?includeActivity=true'));
  expect(await response.json()).toMatchObject({ outstandingLinks: [], outstandingLinksError: expect.stringContaining('could not be loaded') });
});
