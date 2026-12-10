import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CrmAuthError } from "./auth";
import { appointmentCustomerFields, calendarCustomerFields, type CalendarCustomerEditor, type CalendarCustomerFields } from "./calendar-customer-fields";
import type { CrmCalendarEvent, CrmJob, CrmCustomer } from "./types";

const normalizedName = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readSources(db: SupabaseClient, id: string) {
  if (!uuid.test(id)) throw new CrmAuthError(400, "Choose an appointment to edit.");
  const eventResult = await db.from("crm_calendar_events").select("*").eq("id", id).maybeSingle();
  if (eventResult.error) throw new CrmAuthError(502, "Appointment could not be loaded. Please retry.");
  const event = eventResult.data as CrmCalendarEvent | null;
  if (!event) throw new CrmAuthError(404, "Appointment no longer exists.");
  if (event.event_type === "block") throw new CrmAuthError(400, "Calendar blocks do not have customer information.");
  const jobResult = event.job_id ? await db.from("crm_jobs").select("*").eq("id", event.job_id).single() : { data: null, error: null };
  const legacyId = event.meta?.sales_805_appointment_id;
  const legacyResult = legacyId ? await db.from("sales_805_appointments").select("*").eq("id", legacyId).single() : { data: null, error: null };
  if (jobResult.error || legacyResult.error) throw new CrmAuthError(502, "Linked customer information could not be loaded. Please retry.");
  const job = jobResult.data as CrmJob | null;
  // Match the existing customer-file identity convention; rename the same row,
  // never upsert a second customer under the corrected spelling.
  const customerResult = job ? await db.from("crm_customers").select("*").eq("normalized_name", normalizedName(job.customer_name)).maybeSingle() : { data: null, error: null };
  if (customerResult.error) throw new CrmAuthError(502, "Customer file could not be loaded. Please retry.");
  return { event, job, customer: customerResult.data as CrmCustomer | null, legacy: legacyResult.data };
}

type Sources = Awaited<ReturnType<typeof readSources>>;
function revision(sources: Sources) { return createHash("sha256").update(JSON.stringify(sources)).digest("hex"); }
function editor(sources: Sources): CalendarCustomerEditor {
  return { fields: appointmentCustomerFields(sources.event, sources.job), revision: revision(sources), returnVisit: sources.event.meta?.returnVisit === true };
}

export async function loadCalendarCustomerEditor(db: SupabaseClient, id: string) {
  return editor(await readSources(db, id));
}

export function validateCalendarCustomerFields(input: unknown): CalendarCustomerFields {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new CrmAuthError(400, "Customer information is required.");
  const result = {} as CalendarCustomerFields;
  for (const key of calendarCustomerFields) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== "string" || value.length > (key === "notes" ? 10000 : 500)) throw new CrmAuthError(400, `Check the customer ${key}.`);
    result[key] = value.trim();
  }
  if (!result.name || !normalizedName(result.name)) throw new CrmAuthError(400, "Customer name is required.");
  if (result.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) throw new CrmAuthError(400, "Enter a valid email address or leave it blank.");
  return result;
}

export async function saveCalendarCustomerEditor(db: SupabaseClient, payload: { event_id?: unknown; revision?: unknown; fields?: unknown }, actor: { userId: string; email: string }) {
  const fields = validateCalendarCustomerFields(payload?.fields);
  const sources = await readSources(db, String(payload?.event_id || ""));
  if (payload.revision !== revision(sources)) throw new CrmAuthError(409, "Customer or appointment information changed. Close and reopen the editor to review the latest details.");
  const original = editor(sources).fields;
  const changes = calendarCustomerFields.filter(key => fields[key] !== original[key]);
  if (!changes.length) return { event: sources.event };
  const { data, error } = await db.rpc("crm_edit_calendar_customer", {
    p_previous: sources, p_fields: fields, p_changes: changes, p_normalized_name: normalizedName(fields.name),
    p_actor_id: actor.userId, p_actor_email: actor.email
  });
  if (error) {
    if (error.message.includes("CUSTOMER_STALE")) throw new CrmAuthError(409, "Customer information changed. Close and reopen the editor to review the latest details.");
    if (error.code === "23505") throw new CrmAuthError(409, "A customer file already uses that name. No changes were saved.");
    throw new CrmAuthError(502, "Customer information could not be saved. Please retry.");
  }
  return data as { event: CrmCalendarEvent };
}
