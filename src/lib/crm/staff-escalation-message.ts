import { isLegacyQuoteId, isNewFormatQuoteId } from "./quote-id";

export const ESCALATION_KINDS = ["quote_not_sent_24h", "order_not_entered_24h", "deposit_missing_24h", "shipping_unconfirmed_24h"] as const;
export type EscalationKind = typeof ESCALATION_KINDS[number];
export type EscalationFields = { job_id: string; quote_id: string | null; open_hours: number };

export function isEscalationKind(value: string): value is EscalationKind {
  return (ESCALATION_KINDS as readonly string[]).includes(value);
}

export function escalationReason(kind: EscalationKind): string {
  if (kind === "quote_not_sent_24h") return "quote not sent";
  if (kind === "deposit_missing_24h") return "deposit missing";
  if (kind === "shipping_unconfirmed_24h") return "shipping not confirmed";
  return "order not entered";
}

export function validEscalationFields(row: Record<string, unknown>): boolean {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return typeof row.job_id === "string" && uuid.test(row.job_id)
    && (row.quote_id === null || (typeof row.quote_id === "string" && uuid.test(row.quote_id)))
    && Number.isSafeInteger(row.open_hours) && Number(row.open_hours) >= 24 && Number(row.open_hours) <= 1_000_000;
}

/** ASCII/GSM-safe bounded fields; freeform notes, prices and contact numbers never enter SMS. */
export function escalationText(input: EscalationFields & { customer: string; job_number: string; event_type: EscalationKind }): string {
  const customer = input.customer.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z .'-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Customer";
  const knownJobLabel = isNewFormatQuoteId(input.job_number) || isLegacyQuoteId(input.job_number)
    || /^805-(?:\d{1,4}|JOB-[a-f0-9]{8})$/i.test(input.job_number);
  const jobNumber = knownJobLabel && /^805-[a-zA-Z0-9-]+$/.test(input.job_number) && input.job_number.length <= 36 && !/\d{9}/.test(input.job_number)
    ? input.job_number : "805 job";
  const url = input.quote_id ? `https://www.805shutters.com/crm/quote/${input.quote_id}` : `https://www.805shutters.com/crm/job/${input.job_id}`;
  return `805 REMINDER | ${customer} | ${jobNumber} | ${escalationReason(input.event_type)}, ${input.open_hours}h open\n${url}`;
}
