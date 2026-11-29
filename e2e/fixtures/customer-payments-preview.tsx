// Local-only browser fixture. No customer, Square, SMS, or email provider is called.
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { Session } from '@supabase/supabase-js';
import { SquareFinanceWorkspace } from '../../src/components/crm/SquareFinanceWorkspace';
import { CrmNavigation } from '../../src/components/crm/CrmNavigation';
import '../../src/app/globals.css';
import '../../src/components/crm/crm-platinum.css';
const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const rows = [
  { id: 'one', quoteId: 'q1', jobId: 'j1', name: 'Alex Sample', project: '805-0412 · Camarillo', contractTotal: 6400, paid: 0, deposit: 3200, balance: 3200, outstanding: 6400 },
  { id: 'two', quoteId: 'q2', jobId: 'j2', name: 'Jordan Example', project: '805-0398 · Ventura', contractTotal: 4800, paid: 2400, deposit: 0, balance: 2400, outstanding: 2400, shipped: true, soldDate: dayAgo(30) },
  { id: 'three', quoteId: 'q3', jobId: 'j3', name: 'Taylor Demo', project: '805-0407 · Thousand Oaks', contractTotal: 5200, paid: 800, deposit: 1800, balance: 2600, outstanding: 4400 },
  { id: 'four', quoteId: 'q4', jobId: 'j4', name: 'Morgan Preview', project: '805-0386 · Oxnard', contractTotal: 3600, paid: 3600, deposit: 0, balance: 0, outstanding: 0, paidInFull: true },
  { id: 'unlinked', quoteId: null, jobId: 'j5', name: 'Unlinked Sample', project: 'Legacy order', contractTotal: 1000, paid: 0, deposit: 500, balance: 500, outstanding: 1000 },
  { id: 'draft', quoteId: 'q6', jobId: 'j6', name: 'Unsold Sample', project: 'Draft quote', contractTotal: 1000, paid: 0, deposit: 500, balance: 500, outstanding: 1000, sold: false },
  ...(new URLSearchParams(location.search).has('ledger-regression') ? [
    { id: 'ruth-413', quoteId: 'q413', jobId: 'j413', name: 'Ruth Fuentes', project: '805-0413', contractTotal: 1120, paid: 560, deposit: 0, balance: 560, outstanding: 560 },
    { id: 'ruth-258', quoteId: 'q258', jobId: 'j258', name: 'Ruth Fuentes', project: '805-0258', contractTotal: 2280, paid: 1140, deposit: 0, balance: 1140, outstanding: 1140, jobStatus: 'Balance Needed' },
    { id: 'archived', quoteId: 'qa', jobId: 'ja', name: 'Archived Sample', project: 'Archived sale', contractTotal: 900, paid: 400, deposit: 0, balance: 500, outstanding: 500, archived: true, jobStatus: 'Archived' },
    { id: 'unknown', quoteId: 'qu', jobId: 'ju', name: 'Unknown Sample', project: 'Unverified sale', contractTotal: 900, paid: null, deposit: 0, balance: 0, outstanding: null },
  ] : []),
].map((row, i) => ({ soldDate: dayAgo(20), jobStatus: 'Ordered', phone: i === 2 ? null : '(805) 555-0142', email: `${row.id}@example.test`, products: ['Shutters'], archived: false, closed: false, activePayment: true, sold: true, ...row }));
const activity: Record<string, unknown>[] = new URLSearchParams(location.search).has('prior-send') ? [{
  id: 'prior-send', quoteId: 'q2', jobId: 'j2', createdAt: '2026-11-28T17:00:00Z', channel: 'email', paymentType: 'balance', recipient: 't•••@example.test', amount: 2400, status: 'accepted',
}] : [];
const outstandingLinks: {id: string; quoteId: string; jobId: string; amount: number; paymentType: string; firstSentAt: string; lastSentAt: string; lastChannel: string; status: string}[] = new URLSearchParams(location.search).has('prior-send') ? [
  { id: 'link-two', quoteId: 'q2', jobId: 'j2', amount: 2400, paymentType: 'balance', firstSentAt: dayAgo(12), lastSentAt: dayAgo(2), lastChannel: 'email', status: 'open' },
  { id: 'link-one', quoteId: 'q1', jobId: 'j1', amount: 3200, paymentType: 'deposit', firstSentAt: dayAgo(4), lastSentAt: dayAgo(4), lastChannel: 'text', status: 'open' },
] : [];
const history = { environment: 'sandbox', canReview: false, objects: [], allocations: [], payments: [], quotes: [], bankMatches: [], classifications: [], events: [], requests: [], credits: [], entries: [], alerts: [], smsConfigured: false, sync: { history_from: '2020-01-01T00:00:00Z', state: {} }, totals: { completedGrossCents: 0, assignedGrossCents: 0, knownFeeCents: 0, feesPending: 0, completedRefundCents: 0, pendingCount: 0 }, webhook: { configured: false, url: null } };
(window as unknown as { paymentRequests: unknown[] }).paymentRequests = [];
window.fetch = async (url, init) => {
  if (init?.method === 'POST') {
    const request = JSON.parse(String(init.body));
    (window as unknown as { paymentRequests: unknown[] }).paymentRequests.push(request);
    await new Promise(resolve => setTimeout(resolve, 150));
    if (new URLSearchParams(location.search).has('send-error')) return new Response(JSON.stringify({ message: 'Provider acceptance unknown. Review the audit before retrying.' }), { status: 502 });
    const existingLink = outstandingLinks.find(link => link.quoteId === request.quoteId && link.jobId === request.jobId);
    if (existingLink) Object.assign(existingLink, { lastSentAt: new Date().toISOString(), lastChannel: request.channel });
    else outstandingLinks.push({ id: request.idempotencyKey, quoteId: request.quoteId, jobId: request.jobId, amount: request.expectedAmount, paymentType: request.paymentType, firstSentAt: new Date().toISOString(), lastSentAt: new Date().toISOString(), lastChannel: request.channel, status: 'open' });
    activity.unshift({ id: request.idempotencyKey, quoteId: request.quoteId, jobId: request.jobId, createdAt: new Date().toISOString(), channel: request.channel, paymentType: request.paymentType, recipient: request.expectedRecipient, amount: request.expectedAmount, status: 'accepted' });
    if (new URLSearchParams(location.search).has('paid-after-send')) {
      const row = rows.find(item => item.quoteId === request.quoteId)!;
      Object.assign(row, { paid: row.contractTotal, deposit: 0, balance: 0, outstanding: 0, paidInFull: true });
    }
    return new Response(JSON.stringify({ amount: request.expectedAmount, deliveryState: 'accepted', replayed: false }), { status: 200 });
  }
  if (String(url).includes('/mobile/customers')) return new Response(JSON.stringify({ results: rows, activity, ...(new URLSearchParams(location.search).has('history-error') ? { activityError: 'Recent send history unavailable.', outstandingLinksError: 'Checkout history unavailable.' } : {}), outstandingLinks: outstandingLinks.filter(link => rows.some(row => row.quoteId === link.quoteId && row.outstanding !== null && row.outstanding > 0)), asOf: new Date().toISOString() }), { status: 200 });
  return new Response(JSON.stringify(history), { status: 200 });
};
createRoot(document.getElementById('root')!).render(<div className="crm-platinum-shell"><CrmNavigation activeTab="square" onNavigate={() => {}} onRefresh={() => {}} onSignOut={() => {}} busy={false} /><main className="crm-platinum-main"><div className="crm-platinum-topbar">Workspace / Payment Hub · Local test data</div><div className="crm-platinum-content"><SquareFinanceWorkspace session={{ access_token: 'fixture' } as Session} /></div></main></div>);
