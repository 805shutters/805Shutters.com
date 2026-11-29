import { z } from "zod";
import {
  parseQuoteBuildV1,
  QUOTE_BUILD_SCHEMA,
  type QuoteBuildShipping,
} from "@/lib/crm/quote-build-v1";
import { issue } from "./common";

/**
 * The quote-build-v1 shipping object. Rules stay in `parseQuoteBuildV1`
 * (amount, per_line basis, line count, manufacturer). This schema does not
 * restate them.
 */
export const quoteBuildShippingSchema: z.ZodType<QuoteBuildShipping> = z.unknown().superRefine((value, ctx) => {
  if (value == null) {
    issue(ctx, "shipping must be an object.");
    return;
  }
  try {
    const parsed = parseQuoteBuildV1({ shipping: value });
    if (!parsed.shipping) issue(ctx, "shipping must be an object.");
  } catch (error) {
    issue(ctx, error instanceof Error ? error.message : "shipping is invalid.");
  }
}).transform((value) => {
  const shipping = parseQuoteBuildV1({ shipping: value }).shipping;
  if (!shipping) throw new Error("shipping must be an object.");
  return shipping;
});

export { QUOTE_BUILD_SCHEMA };
