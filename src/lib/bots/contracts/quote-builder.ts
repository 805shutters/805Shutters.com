import { z } from "zod";
import {
  parseQuoteBuildV1,
  quoteBuildShadeShippingError,
  QUOTE_BUILD_SCHEMA,
} from "@/lib/crm/quote-build-v1";
import { dollarSchema, issue, uuidSchema } from "./common";
import { quoteBuildShippingSchema } from "./shipping";

const customerSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  customerId: uuidSchema.nullable().optional(),
  jobId: uuidSchema.nullable().optional(),
  candidateId: z.string().trim().min(1).max(200).nullable().optional(),
  confirmNewCustomer: z.boolean().optional(),
});

/**
 * POST /api/crm/quote-front-door/draft/ body that can become a draft.
 * Shipping and lines are checked by `parseQuoteBuildV1`. Shade quotes cannot
 * carry a shipping row. The route also returns saved:false for an incomplete
 * spec; that refusal is `quoteBuilderDraftResponseSchema`.
 */
export const quoteBuilderDraftRequestSchema = z.strictObject({
  manufacturer: z.string().trim().min(1).max(80),
  category: z.string().trim().min(1).max(80),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
  customer: customerSchema,
  spec: z.strictObject({
    answers: z.record(z.string(), z.unknown()).optional(),
    catalog_version: z.string().nullable().optional(),
    previous: z.strictObject({
      manufacturer: z.string().optional(),
      category: z.string().optional(),
    }).optional(),
    multiplier: z.union([z.string(), z.number()]).nullable().optional(),
  }).optional(),
  schema: z.literal(QUOTE_BUILD_SCHEMA).nullable().optional(),
  lines: z.array(z.unknown()).max(40).optional(),
  shipping: quoteBuildShippingSchema.nullable().optional(),
}).superRefine((value, ctx) => {
  const named = value.customer.name?.trim();
  if (!named && !value.customer.customerId && !value.customer.jobId && !value.customer.candidateId) {
    issue(ctx, "Customer name is required.");
  }
  try {
    const parsed = parseQuoteBuildV1({
      schema: value.schema,
      lines: value.lines,
      shipping: value.shipping,
    });
    const shade = quoteBuildShadeShippingError(parsed, {
      manufacturer: value.manufacturer,
      category: value.category,
    });
    if (shade) issue(ctx, shade);
  } catch (error) {
    issue(ctx, error instanceof Error ? error.message : "quote-build-v1 is invalid.");
  }
});

export type QuoteBuilderDraftRequest = z.infer<typeof quoteBuilderDraftRequestSchema>;

const readBackSchema = z.strictObject({
  ready: z.boolean(),
  phase: z.enum(["legend", "multiplier", "ready", "blocked"]),
  summary: z.string(),
  fields: z.array(z.strictObject({
    fieldKey: z.string(),
    label: z.string(),
    valueText: z.string(),
  })),
  multiplier: z.string().nullable(),
  nextField: z.string().nullable(),
});

const quoteBuildTotalsSchema = z.strictObject({
  schema: z.literal(QUOTE_BUILD_SCHEMA),
  merchandise: dollarSchema,
  installation: dollarSchema,
  shadeShipping: dollarSchema,
  shutterShipping: dollarSchema,
  total: dollarSchema,
  shippingLine: z.strictObject({
    productType: z.literal("Shipping"),
    amount: dollarSchema,
    manufacturer: z.string().min(1),
    basis: z.literal("per_line"),
    lineCount: z.number().int().min(1).max(40),
    lineId: uuidSchema.nullable(),
  }).nullable(),
});

/**
 * `saveQuoteFrontDoorDraft` JSON. A saved quote is a draft and `sent` is false.
 * `quoteBuild` is present only when quote-build-v1 shipping was written.
 */
export const quoteBuilderDraftResponseSchema = z.discriminatedUnion("saved", [
  z.strictObject({
    saved: z.literal(true),
    reason: z.null(),
    message: z.string(),
    candidates: z.array(z.record(z.string(), z.unknown())),
    readBack: readBackSchema,
    sent: z.literal(false),
    quote: z.strictObject({
      id: uuidSchema,
      quoteNumber: z.string().nullable(),
      status: z.literal("draft"),
      sent: z.literal(false),
    }),
    quoteBuild: quoteBuildTotalsSchema.optional(),
  }),
  z.strictObject({
    saved: z.literal(false),
    reason: z.string().min(1),
    message: z.string().min(1),
    candidates: z.array(z.record(z.string(), z.unknown())),
    readBack: readBackSchema,
    sent: z.literal(false),
    quote: z.null(),
  }),
]);

export type QuoteBuilderDraftResponse = z.infer<typeof quoteBuilderDraftResponseSchema>;
