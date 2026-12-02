// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';
import type { MobilePaymentCustomer } from '@/lib/crm/mobile-payment-queue';
import { CustomerReceivedPayment, type ReceivedMethod } from './CustomerReceivedPayment';
import { CustomerPaymentsWorkspace } from './CustomerPaymentsWorkspace';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const row: MobilePaymentCustomer = { id: 'row:e1', name: 'Sample Customer', project: 'Sheet row 15', jobId: '', quoteId: null,
  paymentTarget: { kind: 'entry', id: 'e1' }, outstanding: 1910, deposit: 0, balance: 1910, sold: true,
  archived: false, products: [], paid: 500, contractTotal: 2410, soldDate: '2026-04-29',
  phone: null, email: null, address: null, dueType: 'balance', amountDue: 1910, priority: false, activePayment: true,
  shipped: true, closed: false, paidInFull: false, jobStatus: 'Balance Needed', contractUrl: null };
let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
const saved = vi.fn(), close = vi.fn(), fetcher = vi.fn();
const response = (body: unknown, ok = true) => ({ ok, json: async () => body });
async function mount(method: ReceivedMethod = 'cash', latest = row, selected = row) {
  await act(() => root.render(React.createElement(CustomerReceivedPayment, { row: selected, latest, method, token: 'test', refreshing: false, onSaved: saved, onClose: close })));
}
async function submit() { await act(() => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); }
async function input(name: string, value: string) {
  await act(() => { const field = container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true })); });
}
beforeEach(() => { vi.stubGlobal('React', React); vi.stubGlobal('fetch', fetcher); vi.clearAllMocks(); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it.each(['cash', 'check', 'zelle'] as const)('records a full %s receipt for an unlinked legacy ledger', async method => {
  fetcher.mockResolvedValue(response({ entry: { id: 'e1' } })); await mount(method);
  expect(fetcher).not.toHaveBeenCalled();
  expect(container.querySelector<HTMLInputElement>('[name="amount"]')!.value).toBe('1910.00');
  await submit();
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe('/api/crm/bookkeeping/e1'); expect(init.method).toBe('PATCH');
  expect(JSON.parse(init.body)).toMatchObject({ payment_amount: 1910, payment_type: method, payment_expected_balance: 1910, payment_label: 'Balance payment' });
  expect(saved).toHaveBeenCalledOnce();
});
it('records a partial check against the quote ledger and retains its reference', async () => {
  const quoteRow = { ...row, paymentTarget: { kind: 'quote' as const, id: 'q1' } };
  fetcher.mockResolvedValue(response({ quote: { id: 'q1' } })); await mount('check', quoteRow, quoteRow);
  await input('amount', '457.25'); await input('notes', 'Check 1052'); await submit();
  expect(fetcher.mock.calls[0][0]).toBe('/api/crm/quotes/q1');
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ payment_amount: 457.25, payment_notes: 'Check 1052' });
  expect(container.textContent).toContain('$1,452.75');
});
it('retries the exact receipt after a lost response and blocks double submits', async () => {
  let reject!: (reason: Error) => void;
  fetcher.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  await mount(); await submit(); await submit(); expect(fetcher).toHaveBeenCalledOnce();
  await act(() => reject(new Error('Connection lost')));
  expect(saved).not.toHaveBeenCalled(); expect(container.querySelector<HTMLInputElement>('[name="amount"]')!.disabled).toBe(true);
  fetcher.mockResolvedValueOnce(response({ entry: { id: 'e1' } })); await submit();
  expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  expect(saved).toHaveBeenCalledOnce();
});
it('refuses a changed balance and an amount above the balance', async () => {
  await mount('cash', { ...row, outstanding: 1000 }); await submit(); expect(fetcher).not.toHaveBeenCalled();
  expect(container.textContent).toContain('This balance changed');
  await mount(); await input('amount', '1910.01'); await submit(); expect(fetcher).not.toHaveBeenCalled();
});
it('keeps server errors visible without claiming a saved receipt', async () => {
  fetcher.mockResolvedValue(response({ message: 'This balance changed. Refresh.' }, false)); await mount(); await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('This balance changed'); expect(saved).not.toHaveBeenCalled();
});
it('provides all three buttons when sending a link is unavailable and refreshes after recording', async () => {
  let paid = false;
  fetcher.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') { paid = true; return response({ entry: { id: 'e1' } }); }
    return response({ results: [{ ...row, outstanding: paid ? 0 : 1910, balance: paid ? 0 : 1910, paidInFull: paid }], asOf: '2026-12-01', activity: [], outstandingLinks: [] });
  });
  await act(() => root.render(React.createElement(CustomerPaymentsWorkspace, { session: { access_token: 'test' } as Session })));
  const button = (prefix: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="${prefix}"]`)!;
  expect(button('Send payment link').disabled).toBe(true);
  for (const method of ['Cash', 'Check', 'Zelle']) expect(button(`Record ${method}`).disabled).toBe(false);
  await act(() => button('Record Zelle').click()); await submit();
  expect(container.textContent).toContain('$1,910.00 Zelle payment recorded for Sample Customer.');
  expect(container.querySelectorAll('article')).toHaveLength(0);
});
