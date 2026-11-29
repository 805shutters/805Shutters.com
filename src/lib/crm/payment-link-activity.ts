/** Safe, customer-facing projection of the existing send audit. No checkout URLs or provider IDs. */
export type PaymentLinkActivity = {
  id: string;
  quoteId: string;
  jobId: string;
  createdAt: string;
  channel: 'text' | 'email';
  paymentType: 'deposit' | 'balance';
  recipient: string;
  amount: number | null;
  status: 'sending' | 'accepted' | 'failed' | 'unknown';
};

export const paymentLinkActivityLabel = (status: PaymentLinkActivity['status']) => ({
  accepted: 'Accepted for sending', sending: 'Awaiting confirmation',
  failed: 'Not sent', unknown: 'Needs review',
})[status];

export type OutstandingPaymentLink = {
  id: string; quoteId: string; jobId: string; amount: number;
  paymentType: 'deposit' | 'balance'; firstSentAt: string; lastSentAt: string;
  lastChannel: 'text' | 'email'; status: 'open' | 'expired';
};
export type PaymentLinkRecord = {
  id: string; quote_id: string | null; job_id: string; amount_cents: number;
  purpose: 'deposit' | 'balance'; status: string; created_at: string; expires_at: string | null;
  crm_stripe_deliveries: { channel: 'text' | 'email'; status: string; created_at: string }[];
};

/** Use the newest checkout for each exact job/quote, never revive an older paid/replaced link. */
export function outstandingPaymentLinks(
  requests: PaymentLinkRecord[],
  customers: { quoteId: string | null; jobId: string; sold: boolean; archived: boolean; outstanding: number | null }[],
  now = Date.now(),
): OutstandingPaymentLink[] {
  const customersByKey = new Map(customers.map(row => [`${row.quoteId}:${row.jobId}`, row]));
  const ordered = [...requests].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const seen = new Set<string>();
  return ordered.flatMap(request => {
    const key = `${request.quote_id}:${request.job_id}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const customer = customersByKey.get(key);
    if (!request.quote_id || !customer?.sold || customer.archived || !(customer.outstanding !== null && customer.outstanding > 0)
      || !['open', 'expired'].includes(request.status)) return [];
    // A fresh checkout replacing an expired link is still the same unpaid request.
    // Stop at a payment, a different amount/purpose, or an uncertain request.
    const chain: PaymentLinkRecord[] = [];
    for (const prior of ordered.filter(row => row.quote_id === request.quote_id && row.job_id === request.job_id)) {
      if (!['open', 'expired'].includes(prior.status) || prior.purpose !== request.purpose || Number(prior.amount_cents) !== Number(request.amount_cents)) break;
      chain.push(prior);
    }
    const deliveries = chain.flatMap(row => row.crm_stripe_deliveries).filter(item => item.status === 'accepted' && Number.isFinite(Date.parse(item.created_at)))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    if (!deliveries.length) return [];
    const last = deliveries[deliveries.length - 1];
    return [{ id: request.id, quoteId: request.quote_id, jobId: request.job_id,
      amount: Number(request.amount_cents) / 100, paymentType: request.purpose,
      firstSentAt: deliveries[0].created_at, lastSentAt: last.created_at, lastChannel: last.channel,
      status: request.status === 'expired' || request.expires_at && Date.parse(request.expires_at) <= now ? 'expired' : 'open',
    } satisfies OutstandingPaymentLink];
  }).sort((a, b) => Date.parse(a.firstSentAt) - Date.parse(b.firstSentAt));
}

export function outstandingAge(firstSentAt: string, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - Date.parse(firstSentAt)) / 86_400_000));
  return days === 0 ? 'Less than 1 day outstanding' : `${days} ${days === 1 ? 'day' : 'days'} outstanding`;
}
