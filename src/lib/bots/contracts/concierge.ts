import { z } from "zod";
import { issue, uuidSchema } from "./common";

/**
 * JSON body the CRM posts to CONCIERGE_MANAGER_WEBHOOK_URL.
 * `buildConciergeAppointmentPayload` is the source. The receiver must atomically
 * ensure one agent per customer_key and return a verified agent receipt.
 */
export const conciergeAppointmentRequestSchema = z.strictObject({
  customer_key: z.string().startsWith("805:").min(5),
  calendar_event_ids: z.array(z.string()),
  test: z.boolean(),
  event_id: z.string().trim().min(1).max(200),
  job_id: uuidSchema.nullable(),
  customer_name: z.string().nullable(),
  city: z.string().nullable(),
  quote_ids: z.array(z.string()),
  job_number: z.string().nullable(),
  side_mark: z.string().nullable(),
  appointment_start: z.string(),
  appointment_start_utc: z.string(),
  event_type: z.enum(["sales_consult", "measure", "install", "follow_up", "customer_backfill"]),
  created_at: z.string().min(1),
});

export type ConciergeAppointmentRequest = z.infer<typeof conciergeAppointmentRequestSchema>;

/** Required durable receipt after resolving or creating an agent. */
export const conciergeAppointmentResponseSchema = z.strictObject({
  customer_key: z.string().startsWith("805:").min(5),
  agent_id: z.string().trim().min(1),
  accepted: z.literal(true),
  event_id: z.string().trim().min(1).max(200),
});

export type ConciergeAppointmentResponse = z.infer<typeof conciergeAppointmentResponseSchema>;

/** Specialists a concierge bot may ask. Concierge is not in this list. */
export const CONCIERGE_SPECIALISTS = ["fetch", "crm_writer", "quote_builder", "cfo", "staff_alerts"] as const;

/**
 * Planned. Nothing on main sends this. The concierge bots' own instructions
 * (outside this repo) route one question to one specialist.
 */
export const conciergeSpecialistRequestSchema = z.strictObject({
  event: z.literal("specialist_request"),
  status: z.literal("planned"),
  request_id: z.string().trim().min(1).max(200),
  specialist: z.enum(CONCIERGE_SPECIALISTS),
  appointment_event_id: z.string().trim().min(1).max(200),
  job_number: z.string().nullable(),
  customer_name: z.string().nullable(),
  ask: z.string().trim().min(1).max(2000),
});

export type ConciergeSpecialistRequest = z.infer<typeof conciergeSpecialistRequestSchema>;

/** Planned. `empty: true` with `result: null` is the handoff that becomes a staff alert. */
export const conciergeSpecialistResponseSchema = z.strictObject({
  event: z.literal("specialist_response"),
  status: z.literal("planned"),
  request_id: z.string().trim().min(1).max(200),
  specialist: z.enum(CONCIERGE_SPECIALISTS),
  empty: z.boolean(),
  result: z.record(z.string(), z.unknown()).nullable(),
}).superRefine((value, ctx) => {
  if (value.empty && value.result !== null) issue(ctx, "An empty specialist response has no result.");
  if (!value.empty && (value.result === null || Object.keys(value.result).length === 0)) {
    issue(ctx, "A specialist response that is not empty includes a result.");
  }
});

export type ConciergeSpecialistResponse = z.infer<typeof conciergeSpecialistResponseSchema>;
