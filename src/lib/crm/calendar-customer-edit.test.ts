import { beforeEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("./auth", () => ({ CrmAuthError: class extends Error { constructor(public status: number, message: string) { super(message); } } }));
import { loadCalendarCustomerEditor, saveCalendarCustomerEditor, validateCalendarCustomerFields } from "./calendar-customer-edit";
const id = "11111111-1111-4111-8111-111111111111";
const fields = { name: "Linda Example", phone: "8055550100", email: "old@example.com", address: "Old address", city: "Ventura", notes: "" };
const actor = { userId: id, email: "staff@example.com" };
const rpc = vi.fn();
let job: Record<string, unknown>, event: Record<string, unknown>, customer: Record<string, unknown>;
const db = { rpc, from: (table: string) => {
  const result = () => ({ data: ({ crm_calendar_events: event, crm_jobs: job, crm_customers: customer } as Record<string, unknown>)[table], error: null });
  const builder = { select: () => builder, eq: () => builder, maybeSingle: async () => result(), single: async () => result() };
  return builder;
} } as unknown as SupabaseClient;
beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: { event: { id } }, error: null });
  job = { id, customer_name: fields.name, ...fields, meta: {} };
  event = { id, job_id: id, title: fields.name, event_type: "sales_consult", meta: {}, location: fields.address, notes: null };
  customer = { id, display_name: fields.name, normalized_name: "linda example" };
});
it("saves only changed fields using full source snapshots", async () => {
  const loaded = await loadCalendarCustomerEditor(db, id);
  await saveCalendarCustomerEditor(db, { event_id: id, revision: loaded.revision, fields: { ...loaded.fields, name: "Corrected Name" } }, actor);
  expect(rpc).toHaveBeenCalledWith("crm_edit_calendar_customer", expect.objectContaining({ p_changes: ["name"], p_normalized_name: "corrected name", p_previous: { event, job, customer, legacy: null } }));
});
it("rejects a stale form before any write", async () => {
  const loaded = await loadCalendarCustomerEditor(db, id);
  job.phone = "Changed elsewhere";
  await expect(saveCalendarCustomerEditor(db, { event_id: id, revision: loaded.revision, fields }, actor)).rejects.toMatchObject({ status: 409 });
  expect(rpc).not.toHaveBeenCalled();
});
it("does not write or queue sync when nothing changed", async () => {
  const loaded = await loadCalendarCustomerEditor(db, id);
  await saveCalendarCustomerEditor(db, { event_id: id, ...loaded }, actor);
  expect(rpc).not.toHaveBeenCalled();
});
it("requires a name, validates email, and permits cleared optional fields", () => {
  expect(() => validateCalendarCustomerFields({ ...fields, name: " " })).toThrow(/name is required/);
  expect(() => validateCalendarCustomerFields({ ...fields, email: "wrong" })).toThrow(/valid email/);
  expect(() => validateCalendarCustomerFields({ name: "Linda" })).toThrow();
  expect(validateCalendarCustomerFields({ ...fields, phone: "", email: "", address: "" })).toMatchObject({ phone: "", email: "", address: "" });
});
