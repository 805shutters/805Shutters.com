import { z } from "zod";
import { uuidSchema } from "./common";

/**
 * JSON `cfo_ledger.enqueue` posts for the four CRM triggers.
 * Direct calls to enqueue are not validated. These objects are the trigger
 * payloads in `20261128120000_cfo_ledger_webhook_triggers.sql`.
 * Contact columns are not in those payloads.
 */
const nullableText = z.string().nullable();
const ledgerAmount = z.number().finite().nullable();

const stripeObjectSchema = z.strictObject({
  payment_intent_id: z.string().optional(),
  charge_id: z.string().optional(),
  checkout_session_id: z.string().optional(),
  account_id: z.string().optional(),
  request_id: z.string().optional(),
  amount_cents: z.number().int().nonnegative().optional(),
});

const ledgerBase = {
  occurred_at: z.string().min(1),
  quote_id: uuidSchema.nullable(),
  job_id: uuidSchema.nullable(),
  quote_number: nullableText,
  customer_name: nullableText,
  amount: ledgerAmount,
  quote_total: ledgerAmount,
  balance_due: ledgerAmount,
  external_source: nullableText,
  label: nullableText,
};

export const cfoLedgerRequestSchema = z.discriminatedUnion("event_type", [
  z.strictObject({
    ...ledgerBase,
    event_type: z.literal("quote_sold"),
    quote_id: uuidSchema,
    amount_kind: z.literal("quote_total"),
    payment_row_id: z.null(),
    payment_type: z.null(),
    stripe: z.null(),
  }),
  z.strictObject({
    ...ledgerBase,
    event_type: z.literal("payment_closed"),
    quote_id: uuidSchema,
    amount_kind: z.literal("balance_due"),
    payment_row_id: z.null(),
    payment_type: z.null(),
    stripe: z.null(),
  }),
  z.strictObject({
    ...ledgerBase,
    event_type: z.literal("bookkeeping_payment"),
    amount_kind: z.literal("payment_amount"),
    payment_row_id: uuidSchema,
    payment_type: nullableText,
    stripe: stripeObjectSchema.nullable(),
  }),
  z.strictObject({
    ...ledgerBase,
    event_type: z.literal("stripe_allocation"),
    amount_kind: z.literal("payment_amount"),
    external_source: z.literal("stripe"),
    payment_row_id: uuidSchema.nullable(),
    payment_type: nullableText,
    stripe: stripeObjectSchema.nullable(),
  }),
]);

export type CfoLedgerRequest = z.infer<typeof cfoLedgerRequestSchema>;

/**
 * Acknowledgement the CFO may return. `cfo_ledger.enqueue` does not read a
 * body. This object has no charge, transfer, or customer URL.
 */
export const cfoLedgerResponseSchema = z.strictObject({
  received: z.literal(true),
  event_type: z.enum(["quote_sold", "payment_closed", "bookkeeping_payment", "stripe_allocation"]),
});

export type CfoLedgerResponse = z.infer<typeof cfoLedgerResponseSchema>;
