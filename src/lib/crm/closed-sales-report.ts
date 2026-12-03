import type { SupabaseClient } from "@supabase/supabase-js";
import { buildClosedSalesReport } from "./dashboard-metrics";
import { loadCompleteCrmTable } from "./pagination";
import type { CrmBookkeepingEntry, CrmBookkeepingPayment, CrmCustomer, CrmCustomerContract, CrmJob, CrmQuote } from "./types";

/** Read the same complete source ledger used by the CRM sales cards. */
export async function loadClosedSalesReport(supabase: SupabaseClient, now = new Date(), signal?: AbortSignal) {
  const load = (table: string, order = "created_at") =>
    loadCompleteCrmTable(supabase, table, order, "*", "id", [], signal);
  const results = await Promise.all([
    load("crm_jobs"),
    load("crm_quotes"),
    load("crm_customer_contracts"),
    load("crm_quote_bookkeeping_entries", "sold_date"),
    load("crm_customers", "latest_sold_date"),
    load("crm_quote_bookkeeping_payments", "paid_at"),
  ]);
  for (const result of results) if (result.error) throw new Error(`Sales totals unavailable: ${result.error.message}`);
  const [jobs, quotes, contracts, entries, customers, payments] = results.map(result => result.data || []);
  const report = buildClosedSalesReport({ jobs: jobs as CrmJob[], quotes: quotes as CrmQuote[],
    contracts: contracts as CrmCustomerContract[], entries: entries as CrmBookkeepingEntry[], customers: customers as CrmCustomer[],
    payments: payments as CrmBookkeepingPayment[], now, includeCurrentWeek: true });
  return report;
}
