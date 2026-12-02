import { z } from "zod";
import { EMAIL_INTAKE_TYPES, parseEmailIntakeBody, type EmailIntakeInput, type EmailIntakeType } from "@/lib/crm/email-intake";
import { PAYMENT_PROCESSORS } from "@/lib/crm/email-intake/schema";
import { issue, uuidSchema } from "./common";

/**
 * POST /api/crm/email-intake/ body. Validation stays in `parseEmailIntakeBody`
 * and the financial parsers it calls. Unknown keys on the eight operational
 * types are ignored by that parser. INSTALL_INVOICE, PAYMENT, and PAYMENT_VOID reject them.
 */
export const crmWriterRequestSchema: z.ZodType<EmailIntakeInput> = z.unknown().superRefine((value, ctx) => {
  const parsed = parseEmailIntakeBody(value);
  if (!parsed.ok) issue(ctx, parsed.error);
}).transform((value) => {
  const parsed = parseEmailIntakeBody(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
});

export type CrmWriterRequest = z.infer<typeof crmWriterRequestSchema>;

const operationalTypes = [
  "ORDER_CONFIRMED",
  "COST",
  "SHIPPED",
  "DELIVERED",
  "BACKORDER",
  "CONTRACT_COPY",
  "MEASURE_DOC",
  "CUSTOMER_EMAIL",
] as const satisfies readonly Exclude<EmailIntakeType, "INSTALL_INVOICE" | "PAYMENT" | "PAYMENT_VOID">[];

export const CRM_WRITER_OPERATIONAL_TYPES = operationalTypes;

const writeSchema = z.strictObject({
  table: z.string().min(1),
  action: z.enum(["update", "insert"]),
  key: z.record(z.string(), z.string()),
  columns: z.record(z.string(), z.unknown()),
});

/** `resultBody` for the eight non-financial intake types. */
export const crmWriterOperationalResponseSchema = z.strictObject({
  applied: z.boolean(),
  dry_run: z.literal(true).optional(),
  would_apply: z.boolean().optional(),
  type: z.enum(operationalTypes),
  message_id: z.string().min(1),
  quote_id: uuidSchema,
  job_id: uuidSchema,
  job_number: z.string().nullable(),
  manufacturer: z.string().nullable(),
  order_ref: z.string().nullable(),
  reason: z.string().nullable(),
  writes: z.array(writeSchema),
  documents: z.literal("logged_only").optional(),
});

export type CrmWriterOperationalResponse = z.infer<typeof crmWriterOperationalResponseSchema>;

/** `recordPayment` plus `message_id` and `applied`. A ledger row, not a charge. */
export const crmWriterPaymentResponseSchema = z.strictObject({
  type: z.literal("PAYMENT"),
  dry_run: z.boolean(),
  reused: z.boolean(),
  applied: z.boolean(),
  message_id: z.string().min(1),
  quote_id: uuidSchema,
  job_id: uuidSchema,
  job_number: z.string().nullable(),
  payment: z.strictObject({
    id: uuidSchema.nullable(),
    processor: z.enum(PAYMENT_PROCESSORS),
    reference: z.string().min(1),
    amount: z.number().positive(),
    paid_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    external_source: z.enum(["stripe", "square", "zelle", "mercury"]),
    external_id: z.string().min(1),
  }),
});

export type CrmWriterPaymentResponse = z.infer<typeof crmWriterPaymentResponseSchema>;

/** `voidPayment` plus `message_id` and `applied`. The ledger row stays, with amount 0. */
export const crmWriterPaymentVoidResponseSchema = z.strictObject({
  type: z.literal("PAYMENT_VOID"),
  dry_run: z.boolean(),
  reused: z.boolean(),
  applied: z.boolean(),
  message_id: z.string().min(1),
  quote_id: uuidSchema,
  job_id: uuidSchema,
  job_number: z.string().nullable(),
  payment: z.strictObject({
    id: uuidSchema,
    amount: z.literal(0),
    payment_label: z.string().min(1),
  }),
});

export type CrmWriterPaymentVoidResponse = z.infer<typeof crmWriterPaymentVoidResponseSchema>;

/** `recordInstallationInvoice` result plus `message_id` and `applied`. */
export const crmWriterInvoiceResponseSchema = z.strictObject({
  type: z.literal("INSTALL_INVOICE"),
  dry_run: z.boolean(),
  reused: z.boolean(),
  applied: z.boolean(),
  message_id: z.string().min(1),
  quote_id: uuidSchema,
  job_id: uuidSchema,
  job_number: z.string().nullable(),
  invoice: z.strictObject({
    message_id: z.string().min(1),
    document_id: z.string().min(1),
    invoice_number: z.string().min(1),
    amount: z.number().positive(),
    bookkeeping_entry_id: uuidSchema.nullable(),
  }),
});

export type CrmWriterInvoiceResponse = z.infer<typeof crmWriterInvoiceResponseSchema>;

export const crmWriterResponseSchema = z.union([
  crmWriterOperationalResponseSchema,
  crmWriterPaymentResponseSchema,
  crmWriterPaymentVoidResponseSchema,
  crmWriterInvoiceResponseSchema,
]);

export type CrmWriterResponse = z.infer<typeof crmWriterResponseSchema>;

/** The operational list plus the financial types is the live intake list. */
export function crmWriterTypesCoverIntake(): boolean {
  const covered = new Set<string>([...operationalTypes, "INSTALL_INVOICE", "PAYMENT", "PAYMENT_VOID"]);
  return EMAIL_INTAKE_TYPES.every((type) => covered.has(type)) && covered.size === EMAIL_INTAKE_TYPES.length;
}
