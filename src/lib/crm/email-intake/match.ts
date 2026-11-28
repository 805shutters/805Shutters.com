import type { SupabaseClient } from "@supabase/supabase-js";
import { IntakeError } from "./errors";

const QUOTE_COLUMNS =
  "id,job_id,quote_number,status,quote_total,materials_cost,sold_by,sold_at,approved_at,ordered_at";

export type ResolvedIntakeTarget = {
  quoteId: string;
  jobId: string;
  quoteNumber: string | null;
  quoteStatus: string | null;
  customerName: string | null;
  quoteTotal: number | null;
  materialsCost: number | null;
  soldAt: string | null;
};

export type IntakeQuote = {
  id: string;
  job_id: string | null;
  quote_number: string | null;
  status: string | null;
  quote_total: number | string | null;
  materials_cost: number | string | null;
  sold_by: string | null;
  sold_at: string | null;
  approved_at: string | null;
  ordered_at: string | null;
};

type QuoteResult = { data: IntakeQuote[] | null; error: { message: string } | null };

/**
 * Resolve one quote by quote_id, the 805 job number (crm_quotes.quote_number), or both.
 * Two different quotes, or more than one quote for the job number, is a 409.
 */
export async function resolveIntakeQuote(
  db: SupabaseClient,
  input: { quoteId: string | null; jobNumber: string | null }
): Promise<IntakeQuote> {
  let byId: IntakeQuote | null = null;
  if (input.quoteId) {
    const result = await db.from("crm_quotes").select(QUOTE_COLUMNS).eq("id", input.quoteId).maybeSingle();
    if (result.error) throw new IntakeError(502, "Could not load the quote.");
    byId = (result.data as IntakeQuote | null) ?? null;
    if (!byId) throw new IntakeError(422, "No quote matches quote_id.");
  }

  let byNumber: IntakeQuote[] = [];
  if (input.jobNumber) {
    const result = (await db.from("crm_quotes").select(QUOTE_COLUMNS).eq("quote_number", input.jobNumber).limit(3)) as QuoteResult;
    if (result.error) throw new IntakeError(502, "Could not load the 805 job number.");
    byNumber = result.data || [];
    if (byNumber.length > 1) throw new IntakeError(409, "More than one quote uses this 805 job number.");
    if (!byId && byNumber.length === 0) throw new IntakeError(422, "No quote matches this 805 job number.");
  }

  if (byId && input.jobNumber && byNumber[0]?.id !== byId.id) {
    throw new IntakeError(409, "quote_id and the 805 job number identify different quotes.");
  }

  const quote = byId || byNumber[0];
  if (!quote?.job_id) throw new IntakeError(422, "The quote is not linked to a job.");
  return quote;
}
