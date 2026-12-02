'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { MobilePaymentCustomer } from '@/lib/crm/mobile-payment-queue';
import { paymentMoney as money, validPaymentAmount } from '@/lib/crm/customer-payment-request';
import styles from './CustomerPaymentsWorkspace.module.css';

export const receivedMethods = { cash: 'Cash', check: 'Check', zelle: 'Zelle' } as const;
export type ReceivedMethod = keyof typeof receivedMethods;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const canRecordReceivedPayment = (row: MobilePaymentCustomer) => Boolean(row.paymentTarget && row.sold && !row.archived && validPaymentAmount(row.outstanding));

type Receipt = {
  payment_amount: number; payment_type: ReceivedMethod; payment_label: string; paid_at: string;
  payment_notes: string; payment_request_id: string; payment_expected_balance: number;
};

export function CustomerReceivedPayment({ row, latest, method, token, refreshing, onClose, onSaved }: {
  row: MobilePaymentCustomer; latest?: MobilePaymentCustomer; method: ReceivedMethod; token: string;
  refreshing: boolean; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [amount, setAmount] = useState((row.outstanding ?? 0).toFixed(2));
  const [paidAt, setPaidAt] = useState(today);
  const [purpose, setPurpose] = useState(row.deposit >= (row.outstanding ?? Infinity) ? 'Deposit payment' : 'Balance payment');
  const [notes, setNotes] = useState('');
  const [attempt, setAttempt] = useState<Receipt | null>(null);
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const inFlight = useRef(false);
  const stale = !latest || !canRecordReceivedPayment(latest) || latest.outstanding !== row.outstanding
    || latest.paymentTarget?.kind !== row.paymentTarget?.kind || latest.paymentTarget?.id !== row.paymentTarget?.id;
  const value = Number(amount);
  const valid = validPaymentAmount(value) && value <= (row.outstanding ?? 0) && /^\d{4}-\d{2}-\d{2}$/.test(paidAt) && paidAt <= today();
  const locked = saving || Boolean(attempt);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || !row.paymentTarget || (!attempt && (refreshing || stale || !valid))) return;
    const receipt: Receipt = attempt || { payment_amount: value, payment_type: method, payment_label: purpose, paid_at: paidAt,
      payment_notes: notes.trim(), payment_request_id: crypto.randomUUID(), payment_expected_balance: row.outstanding! };
    inFlight.current = true; setSaving(true); setAttempt(receipt); setError('');
    try {
      const response = await fetch(`/api/crm/${row.paymentTarget.kind === 'quote' ? 'quotes' : 'bookkeeping'}/${encodeURIComponent(row.paymentTarget.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(receipt),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'The payment could not be confirmed.');
      if (!(row.paymentTarget.kind === 'quote' ? data.quote : data.entry)) throw new Error('The payment response could not be verified.');
      onSaved(`${money(receipt.payment_amount)} ${receivedMethods[method]} payment recorded for ${row.name}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Payment status is unconfirmed. Retry this same payment to check it without adding a duplicate.');
    } finally { inFlight.current = false; setSaving(false); }
  }
  return <section aria-label="Record received payment">
    <header className={styles.panelHeading}><div><span className={styles.eyebrow}>PAYMENT RECEIVED</span><h2>Record {receivedMethods[method]} payment</h2></div><button type="button" className={styles.button} disabled={saving} onClick={onClose}>Close</button></header>
    <div className={styles.customerHeading}><div><strong>{row.name}</strong><p className={styles.muted}>{row.project}</p></div></div>
    <p className={styles.rowNote}>Outstanding: {money(row.outstanding ?? 0)}. Record money you have already received.</p>
    {refreshing && <p role="status" className={styles.muted}>Checking the latest balance…</p>}
    {!refreshing && stale && !attempt && <p role="alert" className={styles.error}>This balance changed or could not be verified. Close this form and review the latest balance.</p>}
    <form className={styles.receiptForm} onSubmit={save}>
      <label className={styles.field}><span>Amount received ($)</span><input autoFocus name="amount" type="number" inputMode="decimal" min="0.01" max={row.outstanding ?? 0} step="0.01" required value={amount} disabled={locked} onChange={e => setAmount(e.target.value)} /><small>Enter the full balance or a partial payment.</small></label>
      <label className={styles.field}><span>Date received</span><input name="paid_at" type="date" required max={today()} value={paidAt} disabled={locked} onChange={e => setPaidAt(e.target.value)} /></label>
      <label className={styles.field}><span>Payment for</span><select value={purpose} disabled={locked} onChange={e => setPurpose(e.target.value)}><option>Deposit payment</option><option>Balance payment</option></select></label>
      <label className={styles.field}><span>{method === 'check' ? 'Check number / notes (optional)' : 'Reference / notes (optional)'}</span><input name="notes" maxLength={1000} value={notes} disabled={locked} onChange={e => setNotes(e.target.value)} /></label>
      {valid && <p className={styles.rowNote}>Remaining after this payment: <strong>{money(Math.round(((row.outstanding ?? 0) - value) * 100) / 100)}</strong></p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {attempt && !saving && <p className={styles.muted}>Retry checks the same payment without adding a duplicate. If you close, review Payment History before entering it again.</p>}
      <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={saving || (!attempt && (refreshing || stale || !valid))}>{saving ? 'Saving…' : attempt ? 'Retry / confirm this payment' : `Record ${receivedMethods[method]} payment`}</button>
    </form>
  </section>;
}
