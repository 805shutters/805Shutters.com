import type { SupabaseClient } from '@supabase/supabase-js';
import { stripeConfig } from '@/lib/finance/stripe';
import type { MobilePaymentCustomer } from './mobile-payment-queue';
import { outstandingPaymentLinks, type PaymentLinkRecord } from './payment-link-activity';

export async function loadOutstandingPaymentLinks(db: SupabaseClient, customers: MobilePaymentCustomer[]) {
  const { account, livemode } = stripeConfig();
  // Include paid and processing records so older expired links cannot be mistaken for the latest request.
  const result = await db.from('crm_stripe_requests')
    .select('id,quote_id,job_id,amount_cents,purpose,status,created_at,expires_at,crm_stripe_deliveries(channel,status,created_at)')
    .eq('account_id', account).eq('livemode', livemode)
    .order('created_at', { ascending: false }).limit(1000);
  if (result.error) throw new Error('Outstanding payment links could not be loaded. Refresh to try again.');
  return { links: outstandingPaymentLinks((result.data || []) as PaymentLinkRecord[], customers), limited: result.data?.length === 1000 };
}
