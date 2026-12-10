import { z } from "zod";

/**
 * Staff-alert `event_type` for an empty specialist.
 * The go-live check uses `specialist empty`. `specialist no result` is the
 * other wording in that note. `specialist_empty` is not the wire value.
 * Nothing on main produces this event. The staff-alert route accepts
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
