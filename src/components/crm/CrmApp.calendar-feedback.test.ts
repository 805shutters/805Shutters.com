// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';

const harness = vi.hoisted(() => ({
  session: { access_token: 'test-token', user: { id: 'test-user' } } as Session,
  authChanged: (_event: string, _session: Session | null) => {},
  sessionStatus: 200, saveStatus: 200, confirmationSent: true,
  staffSent: true,
  selectSlot: null as null | ((slot: unknown) => void),
  refresh: vi.fn(async () => null),
}));
vi.mock('@/lib/supabase-browser', () => {
  const client = { auth: {
    getSession: async () => ({ data: { session: harness.session } }),
    onAuthStateChange: (callback: typeof harness.authChanged) => { harness.authChanged = callback; return { data: { subscription: { unsubscribe() {} } } }; },
    signOut: async () => {},
  } };
  return { getSupabaseBrowserClient: () => client };
});
vi.mock('./CrmNavigation', () => ({ CrmNavigation: () => React.createElement('nav', null, 'CRM navigation') }));
vi.mock('./StaffWeekCalendar', () => ({ StaffWeekCalendar: (props: { onSelectSlot: typeof harness.selectSlot }) => {
  harness.selectSlot = props.onSelectSlot;
  return React.createElement('div', { 'data-testid': 'calendar' }, 'Staff calendar');
} }));
vi.mock('./useCalendarSnapshot', () => ({ useCalendarSnapshot: () => ({ snapshot: { jobs: [], events: [] }, error: null, loading: false, refresh: harness.refresh }) }));
import { CrmApp } from './CrmApp';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState({}, '', '/crm/calendar/');
  harness.sessionStatus = 200; harness.saveStatus = 200; harness.confirmationSent = true; harness.staffSent = true;
  harness.selectSlot = null; harness.refresh.mockClear();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/session/')) return Response.json(harness.sessionStatus === 200
      ? { email: '805@805shutters.com' } : { message: 'This account is not authorized.' }, { status: harness.sessionStatus });
    if (url.includes('/jobs/') && init?.method === 'POST') return Response.json({ job: { id: 'fixture-job' } });
    if (url.includes('/calendar/') && init?.method === 'POST') return Response.json(harness.saveStatus === 200
      ? { event: { id: 'fixture-event', customerConfirmation: { sent: harness.confirmationSent }, staffNotification: { sent: harness.staffSent, deliveries: [{ rep: 'Jessica', result: { sent: harness.staffSent } }] } } }
      : { message: 'Appointment could not be saved.' }, { status: harness.saveStatus });
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
async function mount() { await act(async () => root.render(React.createElement<NonNullable<Parameters<typeof CrmApp>[0]>>(CrmApp, { initialTab: 'calendar' }))); }
async function saveAppointment() {
  await act(async () => harness.selectSlot!({ date: '2026-12-02', startAt: '2026-12-02T17:00:00Z', endAt: '2026-12-02T18:00:00Z', availableOwners: ['Jessica'] }));
  const form = host.querySelector('form')!;
  (form.elements.namedItem('customer_name') as HTMLInputElement).value = 'Fixture Customer';
  (form.elements.namedItem('phone') as HTMLInputElement).value = '8055550142';
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}
describe('calendar action feedback and CRM access', () => {
  it('shows a staff notification failure while preserving the saved appointment', async () => {
    harness.staffSent = false;
    await mount(); await saveAppointment();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Staff text was not sent to Jessica.');
    expect(host.textContent).toContain('Customer confirmation accepted for sending.');
    expect(host.querySelector('[data-testid="calendar"]')).not.toBeNull();
  });
  it.each([true, false])('keeps the calendar open after a saved appointment (confirmation sent: %s)', async sent => {
    harness.confirmationSent = sent;
    await mount(); await saveAppointment();
    expect(host.querySelector('[data-testid="calendar"]')).not.toBeNull();
    expect(host.querySelector('nav')).not.toBeNull();
    expect(host.textContent).not.toContain('CRM access is blocked.');
    expect(host.querySelector('[role="status"]')?.textContent).toContain(sent
      ? 'Appointment saved. Customer confirmation accepted for sending.' : 'Appointment saved. Customer confirmation was not sent.');
    expect(fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/calendar/') && init?.method === 'POST')).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/jobs/') && !init?.method)).toHaveLength(0);
    expect(harness.refresh).toHaveBeenCalledTimes(1);
  });
  it('shows a failed appointment save in the calendar without claiming access was revoked', async () => {
    harness.saveStatus = 502;
    await mount(); await saveAppointment();
    expect(host.querySelector('[data-testid="calendar"]')).not.toBeNull();
    expect(host.textContent).toContain('Appointment could not be saved.');
    expect(host.textContent).not.toContain('CRM access is blocked.');
  });
  it('still blocks an account rejected by the session endpoint', async () => {
    harness.sessionStatus = 403;
    await mount();
    expect(host.textContent).toContain('CRM access is blocked.');
    expect(host.textContent).toContain('This account is not authorized.');
    expect(host.querySelector('nav')).toBeNull();
    expect(host.querySelector('[data-testid="calendar"]')).toBeNull();
  });
  it('blocks a rejected account even after another account loaded successfully', async () => {
    await mount();
    expect(host.querySelector('nav')).not.toBeNull();
    harness.sessionStatus = 403;
    await act(async () => harness.authChanged('SIGNED_IN', { access_token: 'other-token', user: { id: 'other-user' } } as Session));
    expect(host.textContent).toContain('CRM access is blocked.');
    expect(host.querySelector('nav')).toBeNull();
  });
  it('returns an expired session to the login screen', async () => {
    harness.sessionStatus = 401;
    await mount();
    expect(host.textContent).toContain('CRM login.');
    expect(host.textContent).toContain('Your CRM login expired.');
    expect(host.querySelector('nav')).toBeNull();
  });
});
