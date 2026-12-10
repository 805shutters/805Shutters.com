import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { bookingDatabaseFixture } from "@/lib/booking/database-fixture";
import { appointmentCustomerFields, calendarCustomerFields, type CalendarCustomerFields } from "./calendar-customer-fields";
import type { CrmCalendarEvent, CrmJob, CrmCustomer } from "./types";

const db = new PGlite();
const actor = randomUUID();
type Sources = { event: CrmCalendarEvent; job: CrmJob | null; customer: CrmCustomer | null; legacy: Record<string, unknown> | null };
function table(file: string, name: string) {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf8");
  const start = sql.indexOf(`create table if not exists public.${name} (`);
  return sql.slice(start, sql.indexOf("\n);", start) + 3);
}
beforeAll(async () => {
  await db.exec(bookingDatabaseFixture());
  await db.exec(`create schema auth; create table auth.users(id uuid primary key);
    ${table("20260603020000_create_805_customer_files.sql", "crm_customers")}
    create unique index on crm_customers(normalized_name);
    ${table("20260605000000_harden_805_crm_backend.sql", "crm_activity_events")}
    grant all on crm_customers,crm_activity_events to service_role;
    ${readFileSync("supabase/migrations/20261203184111_calendar_customer_edit.sql", "utf8")}`);
  await db.query("insert into auth.users values($1)", [actor]);
}, 30000);
beforeEach(async () => {
  await db.exec("reset role; truncate crm_customers,crm_activity_events,booking_outbox,booking_requests,booking_route_protections,crm_quotes,crm_calendar_events,crm_jobs,leads,sales_805_appointments,crm_availability_slots cascade");
});
afterAll(() => db.close());

async function sources(id: string) {
  return (await db.query<{ sources: Sources }>(`select jsonb_build_object('event',to_jsonb(e),'job',to_jsonb(j),'customer',to_jsonb(c),'legacy',to_jsonb(l)) sources
    from crm_calendar_events e left join crm_jobs j on j.id=e.job_id
    left join crm_customers c on c.normalized_name=btrim(regexp_replace(lower(j.customer_name),'[^a-z0-9]+',' ','g'))
    left join sales_805_appointments l on l.id::text=e.meta->>'sales_805_appointment_id' where e.id=$1`, [id])).rows[0].sources;
}
async function fixture(returnVisit = false) {
  const job = randomUUID(), event = randomUUID(), customer = randomUUID();
  await db.query("insert into crm_jobs(id,customer_name,phone,email,address,city,notes,status,deposit_paid) values($1,'Linsda Example','8055550100','old@example.com','Old address','Santa Barbara','Original job notes','sold',500)", [job]);
  await db.query("insert into crm_customers(id,display_name,normalized_name,phone,notes,lifetime_value) values($1,'Linsda Example','linsda example','8055550100','Historical customer notes',1500)", [customer]);
  await db.query("insert into crm_calendar_events(id,job_id,title,event_type,status,assigned_to,start_at,end_at,location,notes,meta) values($1,$2,'Linsda Example consultation','sales_consult','scheduled','Jessica','2035-10-01 18:00Z','2035-10-01 19:00Z','Old address','Visit notes',$3)", [event, job, JSON.stringify({ returnVisit })]);
  return sources(event);
}
async function save(previous: Sources, patch: Partial<CalendarCustomerFields>) {
  const fields = { ...appointmentCustomerFields(previous.event, previous.job), ...patch };
  return db.query<{ result: { event: CrmCalendarEvent } }>("select crm_edit_calendar_customer($1,$2,$3,$4,$5,$6) result", [JSON.stringify(previous), JSON.stringify(fields), Object.keys(patch), fields.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), actor, "805@805shutters.com"]);
}
it("renames the same customer, preserves money/schedule and queues only calendar sync", async () => {
  const before = await fixture();
  await db.exec("set role service_role");
  await save(before, { name: "Linda Example" });
  const after = await sources(before.event.id);
  expect(after.job).toMatchObject({ customer_name: "Linda Example", status: "sold", deposit_paid: 500, notes: "Original job notes" });
  expect(after.customer).toMatchObject({ id: before.customer!.id, display_name: "Linda Example", lifetime_value: 1500, notes: "Historical customer notes" });
  for (const key of ["start_at", "end_at", "assigned_to", "status"] as const) expect(after.event[key]).toEqual(before.event[key]);
  expect((await db.query("select * from crm_customers")).rows).toHaveLength(1);
  expect((await db.query<{ kind: string }>("select distinct kind from booking_outbox")).rows.every(row => row.kind === "google_calendar")).toBe(true);
  expect((await db.query("select * from crm_activity_events where action='customer_information_updated'")).rows).toHaveLength(1);
});
it("persists cleared optional fields without fallback resurrecting them", async () => {
  const before = await fixture();
  await save(before, { phone: "", email: "", address: "", city: "", notes: "" });
  const after = await sources(before.event.id);
  const fields = appointmentCustomerFields(after.event, after.job);
  for (const key of calendarCustomerFields.filter(key => key !== "name")) expect(fields[key]).toBe("");
  expect(after.job).toMatchObject({ phone: "", email: null, address: null, city: null, notes: null });
});
it("corrects a protected appointment address with an exception limited to that itinerary", async () => {
  const before = await fixture();
  await db.query(`insert into booking_route_protections(event_id,proof)
    select $1::uuid,jsonb_build_object('signature',booking_private.signature(b),'previous',null,'next',null)
    from booking_commitments b where b.id=($1::uuid)::text`, [before.event.id]);
  await db.exec("select booking_private.validate_protections()");
  await db.exec("set role service_role");
  await save(before, { address: "Corrected address" });
  await db.exec("select booking_private.validate_protections()");
  expect((await db.query("select * from booking_admin_schedule_overrides where event_id=$1", [before.event.id])).rows).toHaveLength(1);
  // An unrelated write cannot keep using the approved address signature.
  await expect(db.query("update crm_calendar_events set location='Unreviewed address' where id=$1", [before.event.id])).rejects.toThrow(/BOOKING_/);
});
it("keeps a return visit separate from its original sold job and customer file", async () => {
  const before = await fixture(true);
  await save(before, { name: "New visit contact", address: "Return visit address", notes: "New visit notes" });
  const after = await sources(before.event.id);
  expect(after.job).toEqual(before.job);
  expect(after.customer).toEqual(before.customer);
  expect(appointmentCustomerFields(after.event, after.job)).toMatchObject({ name: "New visit contact", address: "Return visit address", notes: "New visit notes" });
});
it.each(["event", "job", "customer"] as const)("rejects concurrent %s changes without a partial save", async (source) => {
  const before = await fixture();
  const entity = before[source]!;
  const tableName = { event: "crm_calendar_events", job: "crm_jobs", customer: "crm_customers" }[source];
  await db.query(`update ${tableName} set notes='Changed elsewhere' where id=$1`, [entity.id]);
  await expect(save(before, { name: "Linda Example" })).rejects.toThrow("CUSTOMER_STALE");
  expect((await sources(before.event.id)).event.title).toBe(before.event.title);
  expect((await db.query("select * from crm_activity_events")).rows).toHaveLength(0);
});
it("rolls everything back if the corrected name belongs to another customer", async () => {
  const before = await fixture();
  await db.query("insert into crm_customers(display_name,normalized_name) values('Linda Example','linda example')");
  await expect(save(before, { name: "Linda Example" })).rejects.toThrow(/unique/i);
  expect(await sources(before.event.id)).toEqual(before);
});
it("updates legacy source details so later mirror writes cannot restore the typo", async () => {
  const id = randomUUID();
  await db.query("insert into sales_805_appointments(id,customer_name,customer_address,appointment_date,start_time,end_time,assigned_to) values($1,'Linsda Example','Old address','2035-10-01','11:00','12:00','Jessica')", [id]);
  const eventId = (await db.query<{ id: string }>("select id from crm_calendar_events where meta->>'sales_805_appointment_id'=$1", [id])).rows[0].id;
  await save(await sources(eventId), { name: "Linda Example", email: "new@example.com", address: "New address", city: "Ventura" });
  await db.query("update sales_805_appointments set notes='Later visit note' where id=$1", [id]);
  const after = await sources(eventId);
  expect(after.legacy).toMatchObject({ customer_name: "Linda Example", customer_address: "New address" });
  expect(appointmentCustomerFields(after.event)).toMatchObject({ name: "Linda Example", email: "new@example.com", address: "New address", city: "Ventura" });
  expect(appointmentCustomerFields(after.event).notes).toBe("Later visit note");
});
it.each(["anon", "authenticated"])("denies direct %s access", async role => {
  const before = await fixture();
  await db.exec(`set role ${role}`);
  await expect(save(before, { name: "Linda Example" })).rejects.toThrow(/permission denied/);
});
