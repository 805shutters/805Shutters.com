import { describe, expect, it } from 'vitest';
import type { MobilePaymentCustomer } from './mobile-payment-queue';
import { isOutstandingSale, compareOutstandingSales, saleAge } from './outstanding-payment-balances';

const sale = (overrides: Partial<MobilePaymentCustomer> = {}) => ({
  id: 'contract', name: 'Customer', sold: true, outstanding: 560,
  soldDate: '2026-10-03', archived: false, closed: false, ...overrides,
} as MobilePaymentCustomer);

describe('outstanding sold contracts', () => {
  it('retains each unpaid contract regardless of operational status or ability to send a link', () => {
    const rows = [sale({ id: '805-0413', name: 'Ruth Fuentes' }),
      sale({ id: '805-0258', name: 'Ruth Fuentes', outstanding: 1140 }),
      sale({ archived: true }), sale({ closed: true }), sale({ quoteId: null }),
      sale({ paidInFull: true })]; // Stale status must not override positive ledger evidence.
    expect(rows.filter(isOutstandingSale)).toEqual(rows);
  });
  it('excludes unsold, settled, overpaid and unknown amounts without treating unknown as paid', () => {
    for (const row of [sale({ sold: false }), ...[0, -1, null, NaN, Infinity].map(outstanding => sale({ outstanding }))]) {
      expect(isOutstandingSale(row)).toBe(false);
    }
    expect(isOutstandingSale(sale({ outstanding: 0.01 }))).toBe(true);
  });
  it('sorts by sale age, retaining separate contracts and placing unknown dates last', () => {
    const rows = [sale({ id: 'missing', soldDate: null }), sale({ id: 'later', soldDate: '2026-10-03' }), sale({ id: 'oldest', soldDate: '2026-09-22' })];
    expect(rows.sort(compareOutstandingSales).map(row => row.id)).toEqual(['oldest', 'later', 'missing']);
  });
  it('labels sale age honestly without inventing a payment due date', () => {
    const now = Date.parse('2026-11-29T00:00:00Z');
    expect(saleAge('2026-11-17', now)).toBe('12 days since sale');
    expect(saleAge(null, now)).toBe('Sale date not recorded');
    expect(saleAge('invalid', now)).toBe('Sale date not recorded');
    expect(saleAge('2026-11-28', now)).toBe('1 day since sale');
  });
});
