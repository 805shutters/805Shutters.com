import { z } from "zod";
import { isLegacyQuoteId, isNewFormatQuoteId, normalizeQuoteId } from "@/lib/crm/quote-id";

/** Same UUID shape the Fetch and Quoter guards accept. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const uuidSchema = z.string().regex(UUID_PATTERN, "A UUID is required.");

/** Dollar string with cents, the shape quote-build totals already return. */
export const dollarSchema = z.string().regex(/^\d{1,10}\.\d{2}$/, "Amount must be dollars and cents.");

export const positiveDollarSchema = dollarSchema.refine((value) => value !== "0.00", "Amount must be greater than zero.");

/**
 * Job numbers email intake accepts. The parser uppercases before it checks,
 * so the contract does too.
 */
export const canonicalJobNumberSchema = z.string().trim().min(1).max(40).transform((value, ctx) => {
  const jobNumber = normalizeQuoteId(value);
  if (!isNewFormatQuoteId(jobNumber) && !isLegacyQuoteId(jobNumber)) {
    ctx.addIssue({ code: "custom", message: "job_number must be an 805 job number such as 805-0172 or 805-A2K." });
    return z.NEVER;
  }
  return jobNumber;
});

export function issue(ctx: z.RefinementCtx, message: string) {
  ctx.addIssue({ code: "custom", message });
}
