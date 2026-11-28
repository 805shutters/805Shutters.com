import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { beforeAll, afterAll, beforeEach, expect, it } from "vitest";

const db = new PGlite();
const job = "00000000-0000-4000-8000-000000000001";
const quote = "00000000-0000-4000-8000-000000000002";
const alt = "00000000-0000-4000-8000-000000000003";
const migration = "supabase/migrations/20261128223001_crm_staff_escalations.sql";

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;
    create table crm_jobs(id uuid primary key, created_at timestamptz default now(), status text default 'new', customer_name text default 'Ada', meta jsonb default '{}');
    create table crm_quotes(id uuid primary key, job_id uuid, created_at timestamptz default now(), status text default 'draft',
      quote_number text default '805-100', customer_name text, meta jsonb default '{}', sent_at timestamptz,
      sold_at timestamptz, signed_at timestamptz, approved_at timestamptz, ordered_at timestamptz, received_at timestamptz,
      installed_at timestamptz, archived_at timestamptz, manufacturer_order_ref text, manufacturer_order_url text);
    create table crm_quote_bookkeeping_entries(id uuid default gen_random_uuid(), job_id uuid, quote_id uuid,
      sold_date date, manufacturer_order_ref text, manufacturer_order_url text);
  `);
  await db.exec(readFileSync("supabase/migrations/20261128223000_crm_staff_alerts.sql", "utf8"));
  await db.exec(readFileSync(migration, "utf8"));
});
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`truncate crm_staff_alerts, crm_quotes, crm_jobs, crm_quote_bookkeeping_entries;
    insert into crm_jobs(id,created_at) values('${job}',now()-interval '25 hours');
    insert into crm_quotes(id,job_id) values('${quote}','${job}');`);
});
const candidates = async () => (await db.query<{ event_type: string; open_hours: number; quote_id: string }>("select * from crm_staff_escalation_candidates()")).rows;
const enqueue = (kind = "quote_not_sent_24h", quoteId = quote) => db.query("select * from enqueue_crm_staff_escalation($1::jsonb)", [JSON.stringify({
  job_id: job, quote_id: quoteId, open_hours: 25, customer: "Ada", job_number: "805-100", missing: ["quote not sent"],
  event_type: kind, from_bot: "test", dedupe_key: `${job}:${kind}`,
})]);

it("uses job creation, including exactly 24 hours, instead of draft creation", async () => {
  expect(await candidates()).toMatchObject([{ event_type: "quote_not_sent_24h", open_hours: 25 }]);
  await db.exec("update crm_jobs set created_at=now()-interval '23 hours 59 minutes'");
  expect(await candidates()).toEqual([]);
  await db.exec("begin; update crm_jobs set created_at=now()-interval '24 hours'");
  expect(await candidates()).toMatchObject([{ event_type: "quote_not_sent_24h", open_hours: 24 }]);
  await db.exec("commit");
});

it.each(["sent_at=now()", "status='sent'", "sold_at=now()", "signed_at=now()", "approved_at=now()"])("suppresses a draft when any sibling has %s", async (patch) => {
  await db.exec(`insert into crm_quotes(id,job_id) values('${alt}','${job}'); update crm_quotes set ${patch} where id='${alt}'`);
  expect(await candidates()).toEqual([]);
});

it("uses the sale timestamp and never the last edit or job creation for order reminders", async () => {
  await db.exec("update crm_jobs set status='sold'; update crm_quotes set status='sold', sold_at=now()-interval '23 hours 59 minutes'");
  expect(await candidates()).toEqual([]);
  await db.exec("update crm_quotes set sold_at=now()-interval '25 hours'");
  expect(await candidates()).toMatchObject([{ event_type: "order_not_entered_24h", open_hours: 25 }]);
});

it.each(["ordered_at=now()", "manufacturer_order_ref='ORDER-1'", "manufacturer_order_url='https://example.test/order'", "status='ordered'"])("stops when the quote has %s", async (patch) => {
  await db.exec(`update crm_quotes set sold_at=now()-interval '30 hours', ${patch}`);
  expect(await candidates()).toEqual([]);
});

it.each(["quote", "job"])("stops when a %s bookkeeping row has a manufacturer order", async (scope) => {
  await db.exec(`update crm_quotes set sold_at=now()-interval '30 hours';
    insert into crm_quote_bookkeeping_entries(job_id,quote_id,manufacturer_order_ref)
    values('${job}',${scope === "quote" ? `'${quote}'` : "null"},'ORDER-1')`);
  expect(await candidates()).toEqual([]);
});

it("uses the end of a Pacific sold_date conservatively for legacy bookkeeping", async () => {
  await db.exec(`update crm_quotes set status='sold';
    insert into crm_quote_bookkeeping_entries(job_id,quote_id,sold_date) values('${job}','${quote}',(now() at time zone 'America/Los_Angeles')::date)`);
  expect(await candidates()).toEqual([]);
  await db.exec("update crm_quote_bookkeeping_entries set sold_date=sold_date-3");
  expect(await candidates()).toMatchObject([{ event_type: "order_not_entered_24h" }]);
});

it("selects one overdue sold quote per job without letting an ordered sibling hide it", async () => {
  await db.exec(`update crm_quotes set status='sold',sold_at=now()-interval '30 hours';
    insert into crm_quotes(id,job_id,status,sold_at,ordered_at) values('${alt}','${job}','ordered',now()-interval '48 hours',now())`);
  expect(await candidates()).toMatchObject([{ quote_id: quote, event_type: "order_not_entered_24h" }]);
});

it.each(["status='lost'", "status='closed'", "meta='{" + '"deleted_at":"2026-01-01"' + "}'", "meta='{" + '"is_test":true' + "}'"])("excludes inactive/test jobs: %s", async (patch) => {
  await db.exec(`update crm_jobs set ${patch}`);
  expect(await candidates()).toEqual([]);
});

it("atomically queues once per job/kind despite different quote, age, and concurrent calls", async () => {
  await db.exec(`insert into crm_quotes(id,job_id) values('${alt}','${job}')`);
  const results = await Promise.all([enqueue(), enqueue("quote_not_sent_24h", alt)]);
  expect(results.reduce((sum, result) => sum + result.rows.length, 0)).toBe(1);
  expect((await enqueue("order_not_entered_24h")).rows).toHaveLength(1);
});

it("blocks held rows indefinitely and failed/partial sends for 23 hours; permits the exact boundary", async () => {
  await enqueue();
  await db.exec("update crm_staff_alerts set created_at=now()-interval '48 hours'");
  expect((await enqueue()).rows).toHaveLength(0);
  await db.exec("update crm_staff_alerts set status='failed',twilio_sids=array['SM-partial'],created_at=now()-interval '22 hours 59 minutes'");
  expect((await enqueue()).rows).toHaveLength(0);
  await db.exec("begin; update crm_staff_alerts set created_at=now()-interval '23 hours'");
  expect((await enqueue()).rows).toHaveLength(1);
  await db.exec("commit");
});

it("counts 23 hours from delayed delivery as well as enqueue time", async () => {
  await enqueue();
  await db.exec("update crm_staff_alerts set status='sent',twilio_sids=array['SM1','SM2'],created_at=now()-interval '30 hours',sent_at=now()-interval '22 hours'");
  expect((await enqueue()).rows).toHaveLength(0);
});

it("retains RLS and limits all new RPCs to service_role", async () => {
  for (const signature of ["crm_staff_escalation_candidates()", "enqueue_crm_staff_escalation(jsonb)", "claim_crm_staff_escalation(uuid)"]) {
    const result = await db.query<{ anon: boolean; authenticated: boolean; service: boolean }>(`select
      has_function_privilege('anon',$1,'execute') anon,
      has_function_privilege('authenticated',$1,'execute') authenticated,
      has_function_privilege('service_role',$1,'execute') service`, [signature]);
    expect(result.rows).toEqual([{ anon: false, authenticated: false, service: true }]);
  }
  const rls = await db.query("select relrowsecurity,relforcerowsecurity from pg_class where oid='crm_staff_alerts'::regclass");
  expect(rls.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
});

it("includes a job with no quote without inventing a quote ID or quote number", async () => {
  await db.exec("delete from crm_quotes");
  const result = (await db.query("select quote_id, job_number, event_type from crm_staff_escalation_candidates()")).rows;
  expect(result).toEqual([{ quote_id: null, job_number: "805-JOB-00000000", event_type: "quote_not_sent_24h" }]);
  expect((await db.query("select id from enqueue_crm_staff_escalation($1::jsonb)", [JSON.stringify({
    job_id: job, quote_id: null, open_hours: 25, customer: "Ada", job_number: "805-JOB-00000000",
    missing: ["quote not sent"], from_bot: "test", event_type: "quote_not_sent_24h", dedupe_key: "no-quote",
  })])).rows).toHaveLength(1);
});

it("includes a sold job represented only in bookkeeping", async () => {
  await db.exec(`delete from crm_quotes; update crm_jobs set status='sold';
    insert into crm_quote_bookkeeping_entries(job_id,sold_date) values('${job}',current_date-4)`);
  expect(await candidates()).toMatchObject([{ quote_id: null, event_type: "order_not_entered_24h" }]);
});
