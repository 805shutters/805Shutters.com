import { expect, it } from 'vitest';
import { outstandingAge, outstandingPaymentLinks, type PaymentLinkRecord } from './payment-link-activity';
const now = Date.parse('2026-11-29T20:00:00Z');
const customer = { quoteId: 'quote', jobId: 'job', sold: true, archived: false, outstanding: 5600 };
const request: PaymentLinkRecord = {
  id: 'link', quote_id: 'quote', job_id: 'job', amount_cents: 560000, purpose: 'balance', status: 'open',
  created_at: '2026-11-10T20:00:00Z', expires_at: null,
  crm_stripe_deliveries: [
    { channel: 'text', status: 'accepted', created_at: '2026-11-12T20:00:00Z' },
    { channel: 'email', status: 'accepted', created_at: '2026-11-28T20:00:00Z' },
    { channel: 'email', status: 'failed', created_at: '2026-11-10T20:00:00Z' },
  ],
};
it('ages the first accepted send, preserving the original date after resends', () => {
  const [link] = outstandingPaymentLinks([request], [customer], now);
  expect(link).toMatchObject({ amount: 5600, firstSentAt: '2026-11-12T20:00:00Z', lastSentAt: '2026-11-28T20:00:00Z', lastChannel: 'email' });
  expect(outstandingAge(link.firstSentAt, now)).toBe('17 days outstanding');
});
it('does not call a paid deposit link outstanding just because a final balance remains', () => {
  expect(outstandingPaymentLinks([{ ...request, status: 'paid', purpose: 'deposit' }], [customer], now)).toEqual([]);
});
it('does not revive an old unpaid or expired request after a newer request was paid or is processing', () => {
  for (const status of ['paid', 'processing', 'review', 'creating']) {
    expect(outstandingPaymentLinks([request, { ...request, id: 'new', created_at: '2026-11-29T19:00:00Z', status }], [customer], now)).toEqual([]);
  }
});
it('excludes fully paid, archived, unsold, unlinked, and never-sent requests', () => {
  for (const row of [{ ...customer, outstanding: 0 }, { ...customer, archived: true }, { ...customer, sold: false }, { ...customer, quoteId: 'different' }]) {
    expect(outstandingPaymentLinks([request], [row], now)).toEqual([]);
  }
  expect(outstandingPaymentLinks([{ ...request, crm_stripe_deliveries: [] }], [customer], now)).toEqual([]);
});
it('lists older links first and labels expired links without implying payment', () => {
  const older = { ...request, id: 'older', quote_id: 'quote2', job_id: 'job2', expires_at: '2026-11-13T20:00:00Z', crm_stripe_deliveries: [{ channel: 'text' as const, status: 'accepted', created_at: '2026-11-11T20:00:00Z' }] };
  const result = outstandingPaymentLinks([request, older], [customer, { ...customer, quoteId: 'quote2', jobId: 'job2' }], now);
  expect(result.map(row => row.id)).toEqual(['older', 'link']);
  expect(result[0].status).toBe('expired');
});
it('uses honest elapsed-day labels', () => {
  expect(outstandingAge('2026-11-29T10:00:00Z', now)).toBe('Less than 1 day outstanding');
  expect(outstandingAge('2026-11-28T20:00:00Z', now)).toBe('1 day outstanding');
});

it('preserves the original age when an unpaid expired checkout is replaced', () => {
  const replacement = { ...request, id: 'replacement', created_at: '2026-11-29T19:00:00Z', crm_stripe_deliveries: [{ channel: 'email' as const, status: 'accepted', created_at: '2026-11-29T19:00:00Z' }] };
  const [link] = outstandingPaymentLinks([{ ...request, status: 'expired' }, replacement], [customer], now);
  expect(link.id).toBe('replacement');
  expect(link.firstSentAt).toBe('2026-11-12T20:00:00Z');
  expect(link.lastSentAt).toBe('2026-11-29T19:00:00Z');
  const [afterPayment] = outstandingPaymentLinks([{ ...request, status: 'paid' }, replacement], [customer], now);
  expect(afterPayment.firstSentAt).toBe('2026-11-29T19:00:00Z');
});
