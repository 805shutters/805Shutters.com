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
