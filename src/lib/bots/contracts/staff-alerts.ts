import { z } from "zod";
import { isSaleOrSigningEvent, parseStaffAlertBody } from "@/lib/crm/staff-alert";
import { issue, uuidSchema } from "./common";

/**
 * POST /api/crm/staff-alert/ body. Field checks stay in `parseStaffAlertBody`.
 * Sale and signing event types are rejected here the same way the handler
 * returns 422. The handler parses first and rejects after.
 */
export const staffAlertRequestSchema = z.unknown().superRefine((value, ctx) => {
  const parsed = parseStaffAlertBody(value);
  if (!parsed.ok) {
    issue(ctx, parsed.error);
    return;
  }
  if (isSaleOrSigningEvent(parsed.value.event_type)) {
    issue(ctx, "Sale and contract-signing events are not texted.");
  }
}).transform((value) => {
  const parsed = parseStaffAlertBody(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
});

export type StaffAlertRequest = z.infer<typeof staffAlertRequestSchema>;

/** JSON the route returns. `id` is always present. `sids` and `deliver_at` depend on status. */
export const staffAlertResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("sent"),
    id: uuidSchema,
    sids: z.array(z.string().min(1)).min(1),
  }),
  z.strictObject({
    status: z.literal("held"),
    id: uuidSchema,
    deliver_at: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal("deduped"),
    id: uuidSchema,
  }),
  z.strictObject({
    status: z.literal("rejected"),
    id: uuidSchema,
    error: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal("failed"),
    id: uuidSchema,
    error: z.string().min(1),
  }),
]);

export type StaffAlertResponse = z.infer<typeof staffAlertResponseSchema>;
