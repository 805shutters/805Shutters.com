'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { Check, CheckCircle2, Clock3, CreditCard, Mail, MessageSquare, RefreshCw, Search, Send, Users, X } from 'lucide-react';
import type { MobilePaymentCustomer } from '@/lib/crm/mobile-payment-queue';
import { isOutstandingSale, compareOutstandingSales, saleAge } from '@/lib/crm/outstanding-payment-balances';
import { mobilePhoneTarget } from '@/lib/crm/mobile-customers';
import { paymentMoney as money, squarePaymentMessage, validPaymentAmount, type CustomerPaymentChoice } from '@/lib/crm/customer-payment-request';
import { outstandingAge, paymentLinkActivityLabel, type OutstandingPaymentLink, type PaymentLinkActivity } from '@/lib/crm/payment-link-activity';
import styles from './CustomerPaymentsWorkspace.module.css';
import { CustomerReceivedPayment, canRecordReceivedPayment, receivedMethods, type ReceivedMethod } from './CustomerReceivedPayment';

type Channel = 'text' | 'email';
type Filter = 'owing' | 'deposit' | 'balance' | 'all';
type SendRequest = {
  quoteId: string; jobId: string; paymentType: 'deposit' | 'balance'; requestKind: CustomerPaymentChoice;
  expectedAmount: number; expectedRecipient: string; channel: Channel; idempotencyKey: string; customAmount?: number;
};
const eligible = (row: MobilePaymentCustomer) => Boolean(row.sold && row.quoteId && row.jobId && !row.archived && row.outstanding !== null && row.outstanding > 0);
const validEmail = (value: string | null | undefined) => Boolean(value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
const stamp = (value: string) => new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const matches = (item: PaymentLinkActivity, row: MobilePaymentCustomer) => item.quoteId === row.quoteId && item.jobId === row.jobId;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('');

export function CustomerPaymentsWorkspace({ session }: { session: Session }) {
  const [receipt, setReceipt] = useState<{ row: MobilePaymentCustomer; method: ReceivedMethod } | null>(null);
  const [receiptNotice, setReceiptNotice] = useState('');
  const [rows, setRows] = useState<MobilePaymentCustomer[]>([]);
  const [links, setLinks] = useState<OutstandingPaymentLink[]>([]), [linksError, setLinksError] = useState('');
  const [linksLimited, setLinksLimited] = useState(false);
  const [listView, setListView] = useState<'outstanding' | 'customers'>('outstanding');
  const [activity, setActivity] = useState<PaymentLinkActivity[]>([]), [activityError, setActivityError] = useState('');
  const [query, setQuery] = useState(''), [filter, setFilter] = useState<Filter>('owing');
  const [selected, setSelected] = useState<string | null>(null);
  const [kind, setKind] = useState<CustomerPaymentChoice>('deposit'), [custom, setCustom] = useState('');
  const [channel, setChannel] = useState<Channel>('text');
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [asOf, setAsOf] = useState('');
  const [sending, setSending] = useState(false), [sendError, setSendError] = useState(''), [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState<SendRequest | null>(null), [accepted, setAccepted] = useState(false);
  const sendingRef = useRef(false), controller = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null);
  const api = useCallback(async (init?: RequestInit) => {
    const response = await fetch('/api/crm/mobile/customers?scope=all&includeActivity=true', {
      ...init, cache: 'no-store', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'The payment request could not be completed.');
    return data;
  }, [session.access_token]);
  const refresh = useCallback(async () => {
    controller.current?.abort();
    const pending = new AbortController(); controller.current = pending;
    setLoading(true); setError('');
    try {
      const data = await api({ signal: pending.signal });
      if (!Array.isArray(data.results)) throw new Error('Customer payment data could not be verified. Refresh and try again.');
      if (!pending.signal.aborted) {
        setRows(data.results); setAsOf(data.asOf);
        setActivityError(data.activityError || '');
        setActivity(data.activityError ? [] : data.activity || []);
        setLinksError(data.outstandingLinksError || ''); setLinksLimited(Boolean(data.outstandingLinksLimited));
        setLinks(data.outstandingLinksError ? [] : data.outstandingLinks || []);
      }
    } catch (e) { if (!pending.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load customer payments.'); }
    finally { if (!pending.signal.aborted) setLoading(false); }
  }, [api]);
  useEffect(() => { void refresh(); return () => controller.current?.abort(); }, [refresh]);

  const term = query.trim().toLowerCase();
  const owing = rows.filter(isOutstandingSale);
  const unverified = rows.filter(row => row.sold && (row.outstanding === null || !Number.isFinite(row.outstanding)));
  const owingIds = new Set(owing.map(row => row.id));
  const linksByKey = new Map(links.map(link => [`${link.quoteId}:${link.jobId}`, link]));
  const filtered = rows.filter(row => (listView === 'outstanding' ? owingIds.has(row.id) : (filter === 'all' || (owingIds.has(row.id)
    && (filter === 'owing' || filter === 'deposit' && row.deposit > 0 || filter === 'balance' && row.balance > 0))))
    && (!term || [row.name, row.project, row.phone, row.email, row.address].some(value => value?.toLowerCase().includes(term))))
    .sort((a, b) => listView === 'outstanding' ? compareOutstandingSales(a, b) : 0);
  const lastSends = new Map<string, PaymentLinkActivity>();
  for (const item of activity) {
    const key = `${item.quoteId}:${item.jobId}`;
    if (item.status === 'accepted' && !lastSends.has(key)) lastSends.set(key, item);
  }
  const current = rows.find(row => row.id === selected);
  const history = current ? activity.filter(item => matches(item, current)) : [];
  const selectedLink = current ? linksByKey.get(`${current.quoteId}:${current.jobId}`) : undefined;
  const previouslySent = Boolean(selectedLink) || history.some(item => item.status === 'accepted');
  const amount = current ? kind === 'custom' ? Number(custom) : kind === 'full' ? current.outstanding : current[kind] : null;
  const amountValid = validPaymentAmount(amount) && current?.outstanding !== null && amount <= (current?.outstanding ?? 0);
  const recipient = current ? channel === 'text' ? current.phone : current.email : null;
  const contactValid = channel === 'text' ? Boolean(mobilePhoneTarget(recipient)) : validEmail(recipient);
  // Keep a receipt review or unresolved send on its selected customer.
  const locked = Boolean(receipt) || sending || (attempt !== null && !accepted);
  const formLocked = locked || accepted;
  const ready = Boolean(current && eligible(current) && amountValid && contactValid && !loading && !error && !activityError && !linksError);
  const message = current && amountValid ? squarePaymentMessage(current.name, '[Secure payment link]', {
    amount: amount!, paymentType: kind === 'deposit' ? 'deposit' : 'balance', customAmount: kind === 'custom', fullAmount: kind === 'full',
  }) : null;

  function choose(row: MobilePaymentCustomer) {
    if (locked) return;
    const link = linksByKey.get(`${row.quoteId}:${row.jobId}`);
    const prior = link ? { amount: link.amount, paymentType: link.paymentType, channel: link.lastChannel } : lastSends.get(`${row.quoteId}:${row.jobId}`);
    const priorAmount = prior?.amount;
    const canReuseAmount = validPaymentAmount(priorAmount) && priorAmount <= (row.outstanding ?? 0);
    const nextKind: CustomerPaymentChoice = canReuseAmount
      ? priorAmount === row[prior!.paymentType] ? prior!.paymentType
        : prior!.paymentType === 'balance' && priorAmount === row.outstanding ? 'full' : 'custom'
      : row.deposit > 0 ? 'deposit' : 'balance';
    setSelected(row.id); setKind(nextKind); setCustom(nextKind === 'custom' ? String(priorAmount) : '');
    setChannel(prior?.channel === 'email' && validEmail(row.email) ? 'email' : mobilePhoneTarget(row.phone) ? 'text' : 'email');
    setSendError(''); setNotice(''); setAttempt(null); setAccepted(false);
    requestAnimationFrame(() => { panel.current?.focus({ preventScroll: true }); if (window.innerWidth < 1000) panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    // Every new review reads current balances, including a deliberate resend after success.
    void refresh();
  }
  function recordReceived(row: MobilePaymentCustomer, method: ReceivedMethod) {
    if (locked || loading || error || !canRecordReceivedPayment(row)) return;
    setReceipt({ row, method }); setReceiptNotice('');
    requestAnimationFrame(() => { panel.current?.focus({ preventScroll: true }); if (window.innerWidth < 1000) panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    void refresh();
  }
  async function send() {
    if (sendingRef.current || accepted || (!attempt && !ready) || !current) return;
    const request: SendRequest = attempt || {
      quoteId: current.quoteId!, jobId: current.jobId, paymentType: kind === 'deposit' ? 'deposit' : 'balance', requestKind: kind,
      expectedAmount: amount!, expectedRecipient: recipient!, channel, idempotencyKey: crypto.randomUUID(),
      ...(kind === 'custom' ? { customAmount: amount! } : {}),
    };
    sendingRef.current = true; setSending(true); setAttempt(request); setSendError(''); setNotice('');
    try {
      const result = await api({ method: 'POST', body: JSON.stringify(request) });
      if (result.deliveryState !== 'accepted') throw new Error('Send status is unconfirmed. Check this request before trying again.');
      setAccepted(true);
      setActivity(items => [{ id: request.idempotencyKey, quoteId: request.quoteId, jobId: request.jobId,
        createdAt: new Date().toISOString(), channel: request.channel, paymentType: request.paymentType, recipient: result.recipient || request.expectedRecipient,
        amount: result.amount, status: 'accepted',
      } as PaymentLinkActivity, ...items.filter(item => item.id !== request.idempotencyKey)]);
      void refresh();
      setNotice(`${request.channel === 'text' ? 'Text' : 'Email'} provider accepted the ${money(result.amount)} payment link${result.replayed ? ' (previous send confirmed; no new message sent)' : ''}. Delivery is not yet confirmed.`);
    } catch (e) { setSendError(e instanceof Error ? e.message : 'Could not confirm the send. Check this request before trying again.'); }
    finally { sendingRef.current = false; setSending(false); }
  }
  function closeRequest() { setAttempt(null); setAccepted(false); setSelected(null); setNotice(''); setSendError(''); void refresh(); }

  return <section className={styles.workspace} aria-label="Customer payments">
    <header className={styles.intro}><div><span className={styles.eyebrow}>CUSTOMER PAYMENTS</span><h2>Collect and record customer payments.</h2><p>Send a secure link or record a payment received by cash, check, or Zelle.</p></div><button className={styles.button} disabled={loading || locked} onClick={() => void refresh()}><RefreshCw size={16} aria-hidden="true" />Refresh</button></header>
    <div className={styles.overview} aria-label="Outstanding payment overview">
      <div><span><Users size={17} aria-hidden="true" />Jobs with a balance</span><strong>{loading && !rows.length ? '—' : owing.length}</strong><small>Across all sold contracts</small></div>
      <div><span>Deposits to collect</span><strong>{loading && !rows.length ? '—' : money(owing.reduce((sum, row) => sum + row.deposit, 0))}</strong><small>Remaining deposit amounts</small></div>
      <div><span>Balances to collect</span><strong>{loading && !rows.length ? '—' : money(owing.reduce((sum, row) => sum + row.balance, 0))}</strong><small>Remaining balance amounts</small></div>
    </div>
    {loading && <p className={styles.muted} role="status">{rows.length ? 'Refreshing balances…' : 'Loading customers and balances…'}</p>}
    {error && <p className={styles.error} role="alert">{error} <button className={styles.button} disabled={locked} onClick={() => void refresh()}>Try again</button></p>}
    {activityError && <p className={styles.error} role="alert">{activityError}</p>}
    {linksError && <p className={styles.error} role="alert">{linksError}</p>}
    {unverified.length > 0 && <p className={styles.error} role="alert">{unverified.length} sold {unverified.length === 1 ? 'contract has an' : 'contracts have'} unverified balance. Review All customers; these amounts are excluded from the totals.</p>}
    {attempt && !accepted && !sending && <p className={styles.pendingBanner}><Clock3 size={18} aria-hidden="true" />A send needs confirmation. Check its status in the payment panel before sending another message.</p>}
    {receiptNotice && <p className={styles.notice} role="status">{receiptNotice}</p>}
    <div className={styles.layout} data-selected={Boolean(current || receipt)}>
      <div className={styles.list}>
        <header className={styles.listHeader}><h2>{listView === 'outstanding' ? 'Outstanding payments' : 'Customers'}</h2><span>{filtered.length} {filtered.length === 1 ? 'result' : 'results'}</span></header>
        <div className={styles.listViews} aria-label="Customer list view"><button aria-pressed={listView === 'outstanding'} onClick={() => setListView('outstanding')}>Outstanding</button><button aria-pressed={listView === 'customers'} onClick={() => { setListView('customers'); setFilter('all'); }}>All customers</button></div>
        {listView === 'outstanding' && <p className={styles.listHint}>Every sold contract with money owed · Oldest sale first.</p>}
        {listView === 'outstanding' && linksLimited && <p className={styles.listHint}>Link history covers the latest 1,000 requests. All outstanding balances are included.</p>}
        <div className={styles.toolbar}>
          <label className={styles.search}><Search size={18} aria-hidden="true" /><input aria-label="Search customer payments" placeholder="Search name, job, email…" value={query} onChange={e => setQuery(e.target.value)} /></label>
          {listView === 'customers' && <select aria-label="Payment status" value={filter} onChange={e => setFilter(e.target.value as Filter)}><option value="owing">All outstanding payments</option><option value="deposit">Deposit outstanding</option><option value="balance">Balance outstanding</option><option value="all">All customers</option></select>}
        </div>
        <div className={styles.customerList}>{filtered.map(row => {
          const link = linksByKey.get(`${row.quoteId}:${row.jobId}`);
          const lastSent = lastSends.get(`${row.quoteId}:${row.jobId}`);
          return <article key={row.id} className={`${styles.row} ${current?.id === row.id ? styles.selected : ''}`}>
            <div className={styles.person}><span className={styles.avatar} aria-hidden="true">{initials(row.name)}</span><div><button className={styles.customerName} disabled={locked || loading || Boolean(error) || !eligible(row)} onClick={() => choose(row)} aria-label={`Review payment for ${row.name}, ${row.project}`}>{row.name}</button><p className={styles.muted}>{row.project}</p></div><div className={styles.rowAmount}><strong>{!row.sold ? '—' : row.outstanding === null ? 'Unverified' : money(row.outstanding)}</strong><span>outstanding</span></div></div>
            <p className={styles.jobStatus}>Job status: <strong>{row.jobStatus || 'Status unavailable'}</strong></p>
            {listView === 'outstanding' && <p className={styles.rowNote}>{saleAge(row.soldDate)}{row.soldDate && Number.isFinite(Date.parse(row.soldDate)) ? ` · Sold ${new Date(row.soldDate).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}` : ''}</p>}
            {listView === 'outstanding' && !link && <p className={styles.rowNote}>{lastSent ? `Last ${lastSent.channel === 'text' ? 'text' : 'email'} accepted · ${stamp(lastSent.createdAt)}` : activityError || linksError ? 'Link history unavailable' : 'No recent link send recorded'}</p>}
            {listView === 'outstanding' && link && <div className={styles.linkAge}><strong><Clock3 size={15} aria-hidden="true" />{outstandingAge(link.firstSentAt).replace(' outstanding', ' since first link')}</strong><span>First sent {stamp(link.firstSentAt)}</span>{link.lastSentAt !== link.firstSentAt && <span>Last sent {stamp(link.lastSentAt)} · {link.lastChannel === 'text' ? 'Text' : 'Email'}</span>}{link.status === 'expired' && <span className={styles.expired}>Link expired · A fresh checkout is needed</span>}</div>}
            <p className={styles.rowNote}>{row.products.join(' · ') || 'Customer payment'}</p>
            <div className={styles.rowFooter}><span className={styles.badge} data-paid={row.paidInFull}>{row.archived ? 'Archived' : !row.sold ? 'Sale not recorded' : row.outstanding === null ? 'Needs review' : row.outstanding <= 0 ? row.paidInFull ? 'Paid in full' : 'No balance' : row.deposit > 0 ? 'Deposit due' : 'Balance due'}</span>
              <button className={styles.rowAction} disabled={locked || loading || Boolean(error) || !eligible(row)} onClick={() => choose(row)} aria-label={`${lastSent || link ? 'Resend' : 'Send'} payment link to ${row.name}, ${row.project}`}>{lastSent || link ? <RefreshCw size={14} aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}{row.paidInFull ? 'Fully paid' : lastSent || link ? 'Resend link' : 'Send link'}</button></div>
            <div className={styles.receiptActions} aria-label={`Record payment received from ${row.name}, ${row.project}`}><span>Paid by</span>{(Object.keys(receivedMethods) as ReceivedMethod[]).map(method => <button type="button" key={method} className={styles.button} disabled={locked || loading || Boolean(error) || !canRecordReceivedPayment(row)} onClick={() => recordReceived(row, method)} aria-label={`Record ${receivedMethods[method]} payment for ${row.name}, ${row.project}`}>{receivedMethods[method]}</button>)}</div>
            {lastSent && listView === 'customers' && <p className={styles.lastSent}><Clock3 size={13} aria-hidden="true" />Last {lastSent.channel === 'text' ? 'text' : 'email'} accepted · {stamp(lastSent.createdAt)}</p>}
            {!eligible(row) && row.outstanding !== null && row.outstanding > 0 && <p className={styles.rowNote}>{row.archived ? 'Restore this job before requesting payment.' : !row.sold ? 'Record the sale before requesting payment here.' : 'A linked customer contract is needed to send a payment link.'}</p>}
          </article>;
        })}</div>
        {!loading && !error && !filtered.length && <div className={styles.emptyList}><Search size={24} aria-hidden="true" /><strong>{listView === 'outstanding' && !term ? 'No outstanding balances' : 'No customers found'}</strong><p>{listView === 'outstanding' && !term ? 'No sold contracts have a verified remaining balance.' : 'Try a different name or payment status.'}</p><button className={styles.button} onClick={() => { setQuery(''); setFilter('all'); setListView('customers'); }}>View all customers</button></div>}
      </div>
      <aside className={styles.panel} ref={panel} tabIndex={-1} aria-label={receipt ? "Received payment panel" : "Send payment link"}>
        {receipt ? <CustomerReceivedPayment row={receipt.row} latest={error ? undefined : rows.find(row => row.id === receipt.row.id)} method={receipt.method} token={session.access_token} refreshing={loading}
          onClose={() => { setReceipt(null); void refresh(); }} onSaved={message => { setReceiptNotice(message); setReceipt(null); setSelected(null); setAttempt(null); setAccepted(false); void refresh(); }} /> : current ? <>
          <header className={styles.panelHeading}><div><span className={styles.eyebrow}>{previouslySent ? 'FOLLOW UP' : 'NEW REQUEST'}</span><h2>{accepted ? 'Your link is on its way' : previouslySent ? 'Resend a payment link' : 'Request a payment'}</h2></div><button className={styles.iconButton} aria-label="Close payment panel" disabled={locked} onClick={closeRequest}><X size={20} /></button></header>
          <div className={styles.customerHeading}><span className={styles.avatar} aria-hidden="true">{initials(current.name)}</span><div><strong>{current.name}</strong><p className={styles.muted}>{current.project}</p></div></div>
          <p className={styles.jobStatus}>Job status: <strong>{current.jobStatus || 'Status unavailable'}</strong></p>
          {selectedLink && <p className={styles.selectedLinkAge}>{outstandingAge(selectedLink.firstSentAt).replace(' outstanding', ' since first link')} · First sent {stamp(selectedLink.firstSentAt)}</p>}
          {notice && <div className={styles.notice} role="status"><CheckCircle2 size={21} aria-hidden="true" /><div><strong>Accepted for sending</strong><p>{notice}</p></div></div>}
          <dl className={styles.summary}><div><dt>Contract total</dt><dd>{money(current.contractTotal)}</dd></div><div><dt>Received</dt><dd>{current.paid === null ? 'Not verified' : money(current.paid)}</dd></div><div><dt>Still owed</dt><dd>{current.outstanding === null ? 'Not verified' : money(current.outstanding)}</dd></div></dl>
          <div className={styles.composer}>
            <div className={styles.amountSection}>
              <label className={styles.field}><span>Payment requested</span><select aria-label="Payment requested" value={kind} disabled={formLocked} onChange={e => setKind(e.target.value as CustomerPaymentChoice)}>{current.deposit > 0 && <option value="deposit">Remaining deposit · {money(current.deposit)}</option>}{current.balance > 0 && <option value="balance">Remaining balance · {money(current.balance)}</option>}<option value="full">Entire amount owed · {money(current.outstanding ?? 0)}</option><option value="custom">Specific amount</option></select></label>
              {kind === 'custom' && <label className={styles.field}><span>Specific amount ($)</span><input aria-label="Specific amount ($)" type="number" inputMode="decimal" min="0.01" max={current.outstanding ?? 0} step="0.01" value={custom} disabled={formLocked} onChange={e => setCustom(e.target.value)} aria-describedby="payment-amount-help" /><small id="payment-amount-help">Up to {money(current.outstanding ?? 0)} currently owed.</small></label>}
              {!amountValid && <p className={styles.error} role="alert">Enter a positive amount up to the total owed, with no more than two decimal places.</p>}
              <div className={styles.requestAmount}><span>Amount on payment link</span><strong>{amountValid ? money(amount!) : '—'}</strong><small>Secure checkout · No payment recorded by sending</small></div>
            </div>
            <fieldset className={styles.channels} disabled={formLocked}><legend>How would you like to send it?</legend><div>
              <button type="button" aria-label="Text message" className={styles.channelCard} aria-pressed={channel === 'text'} disabled={!mobilePhoneTarget(current.phone)} onClick={() => setChannel('text')}><span><MessageSquare size={21} aria-hidden="true" />{channel === 'text' && <Check size={16} aria-hidden="true" />}</span><strong>Text message</strong><small>{mobilePhoneTarget(current.phone) ? current.phone : 'No valid phone saved'}</small></button>
              <button type="button" aria-label="Email" className={styles.channelCard} aria-pressed={channel === 'email'} disabled={!validEmail(current.email)} onClick={() => setChannel('email')}><span><Mail size={21} aria-hidden="true" />{channel === 'email' && <Check size={16} aria-hidden="true" />}</span><strong>Email</strong><small>{validEmail(current.email) ? current.email : 'No valid email saved'}</small></button>
            </div></fieldset>
            {!contactValid && <p className={styles.error}>A valid customer {channel === 'text' ? 'phone number' : 'email address'} is required. Update their contact details in Customer Info.</p>}
            <div className={styles.preview}><div className={styles.previewHeading}><span>{channel === 'text' ? <MessageSquare size={16} aria-hidden="true" /> : <Mail size={16} aria-hidden="true" />}Message preview</span><span>{channel === 'text' ? 'SMS' : 'EMAIL'}</span></div><p className={styles.recipient}>To: {recipient || 'No contact available'}{channel === 'email' && <><br />From: 805@805shutters.com</>}</p><div className={styles.message}>{message ? channel === 'text' ? message.sms : `Subject: ${message.subject}\n\n${message.text}` : 'Enter a valid amount to preview the message.'}</div></div>
            <div className={styles.sendArea}>
              {accepted ? <><button className={`${styles.button} ${styles.primary} ${styles.send}`} disabled={loading || !eligible(current)} onClick={() => choose(current)}><RefreshCw size={17} aria-hidden="true" />Resend link</button><p>Review the amount and delivery method before sending again.</p><button className={styles.textButton} onClick={closeRequest}>Choose another customer</button></> : <><button type="button" className={`${styles.button} ${styles.primary} ${styles.send}`} disabled={sending || (!attempt && !ready)} onClick={() => void send()}><Send size={17} aria-hidden="true" />{sending ? 'Sending…' : attempt ? 'Check send status' : `${previouslySent ? 'Resend' : 'Send'} ${channel === 'text' ? 'text' : 'email'} link`}</button><p>{attempt ? 'Checking uses the same request and will not send a duplicate.' : `Sends one ${channel === 'text' ? 'text message' : 'email'} to the contact shown above.`}</p></>}
              {sendError && <p className={styles.error} role="alert">{sendError}</p>}
              {attempt && !accepted && <button type="button" className={styles.textButton} disabled={sending} onClick={closeRequest}>Close request & refresh</button>}
            </div>
          </div>
          <section className={styles.history} aria-label="Recent link activity"><header><h3>Recent link activity</h3><Clock3 size={17} aria-hidden="true" /></header><p className={styles.muted}>From the latest 500 requests. Acceptance does not confirm delivery or payment.</p>
            {history.length ? <ol>{history.slice(0, 8).map(item => <li key={item.id}><span className={styles.historyIcon}>{item.channel === 'text' ? <MessageSquare size={17} aria-hidden="true" /> : <Mail size={17} aria-hidden="true" />}</span><div><strong>{item.channel === 'text' ? 'Text message' : 'Email'} · {item.amount === null ? 'Amount unverified' : money(item.amount)}</strong><p>{item.recipient} · {stamp(item.createdAt)}</p><span className={styles.activityStatus} data-status={item.status}>{paymentLinkActivityLabel(item.status)}</span></div></li>)}</ol> : <p className={styles.historyEmpty}>{activityError ? 'Activity is temporarily unavailable.' : 'No recent sends recorded for this customer. New requests will appear here.'}</p>}
          </section>
        </> : <div className={styles.emptyPanel}><span className={styles.emptyIcon}><Send size={30} aria-hidden="true" /></span><span className={styles.eyebrow}>READY WHEN YOU ARE</span><h2>Make the next payment easy.</h2><p>Select a customer to send or resend a payment link. You’ll review everything before it goes out.</p><div className={styles.emptyFeatures}><span><MessageSquare size={19} aria-hidden="true" />Send a text</span><span><Mail size={19} aria-hidden="true" />Send an email</span><span><Clock3 size={19} aria-hidden="true" />See recent sends</span></div></div>}
      </aside>
    </div>
    <p className={styles.footer}><CreditCard size={15} aria-hidden="true" />Balances match Customer Info / Payments{asOf ? ` · Updated ${stamp(asOf)}` : ''}</p>
  </section>;
}
