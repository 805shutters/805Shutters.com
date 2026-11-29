import { z } from "zod";
import { canonicalJobNumberSchema, positiveDollarSchema, uuidSchema } from "./common";

/**
 * Staff-alert `event_type` for an empty specialist.
 * The go-live check uses `specialist empty`. `specialist no result` is the
 * other wording in that note. `specialist_empty` is not the wire value.
 * Nothing on main produces this event. The staff-alert route would accept
 * the string because it is not a sale or signing token.
 */
export const SPECIALIST_EMPTY_EVENT_TYPES = ["specialist empty", "specialist no result"] as const;

export const specialistEmptyEventSchema = z.strictObject({
  customer: z.string().trim().min(1),
  job_number: z.string().trim().min(1),
  from_bot: z.string().trim().min(1),
  event_type: z.enum(SPECIALIST_EMPTY_EVENT_TYPES),
  missing: z.union([
    z.string().trim().min(1),
    z.array(z.string().trim().min(1)).min(1),
  ]),
});

export type SpecialistEmptyEvent = z.infer<typeof specialistEmptyEventSchema>;

/**
 * Planned. Concierge tells CFO a balance is open. Not a staff text, and not
 * a cfo-ledger webhook event. Main has no producer.
 */
export const balanceOpenEventSchema = z.strictObject({
  event: z.literal("BALANCE_OPEN"),
  status: z.literal("planned"),
  quote_id: uuidSchema,
  job_id: uuidSchema.nullable(),
  job_number: canonicalJobNumberSchema,
  customer_name: z.string().trim().min(1).max(200),
  balance_due: positiveDollarSchema,
  quote_total: positiveDollarSchema,
  flagged_at: z.iso.datetime({ offset: true }),
});

export type BalanceOpenEvent = z.infer<typeof balanceOpenEventSchema>;

/**
 * Planned. CFO asks the CRM to send the customer payment link. The object has
 * no URL. The CRM's staff payment-link routes send it. Main has no producer.
 */
export const paymentLinkRequestedEventSchema = z.strictObject({
  event: z.literal("payment_link_requested"),
  status: z.literal("planned"),
  quote_id: uuidSchema,
  job_id: uuidSchema.nullable(),
  job_number: canonicalJobNumberSchema,
  purpose: z.literal("balance"),
  channels: z.strictObject({
    email: z.boolean().optional(),
    sms: z.boolean().optional(),
  }),
  note: z.string().max(500).nullable(),
}).superRefine((value, ctx) => {
  if (value.channels.email === false && value.channels.sms === false) {
    ctx.addIssue({ code: "custom", message: "The CRM sends the link on at least one channel." });
  }
});

export type PaymentLinkRequestedEvent = z.infer<typeof paymentLinkRequestedEventSchema>;

/** CRM acknowledgement. No customer URL is returned to the bot. */
export const paymentLinkRequestedResponseSchema = z.strictObject({
  event: z.literal("payment_link_requested"),
  accepted: z.literal(true),
  sender: z.literal("crm"),
  quote_id: uuidSchema,
});

export type PaymentLinkRequestedResponse = z.infer<typeof paymentLinkRequestedResponseSchema>;

/**
 * Planned staff alert when the balance is still unpaid 24 hours after the
 * payment-link request. `hours_unpaid` is 24. Main has no timer for this.
 * Draft PR 134 is a different 24-hour reminder and is not this event.
 */
export const balanceUnpaid24hEventSchema = z.strictObject({
  customer: z.string().trim().min(1),
  job_number: canonicalJobNumberSchema,
  from_bot: z.string().trim().min(1),
  event_type: z.literal("balance_unpaid_24h"),
  missing: z.array(z.string().trim().min(1)).min(1),
  quote_id: uuidSchema,
  balance_due: positiveDollarSchema,
  hours_unpaid: z.literal(24),
});

export type BalanceUnpaid24hEvent = z.infer<typeof balanceUnpaid24hEventSchema>;
