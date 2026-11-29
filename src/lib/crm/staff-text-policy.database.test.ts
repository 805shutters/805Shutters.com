import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

const db = new PGlite();
const job = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const quote = "00000000-0000-4000-8000-000000000011";
const otherQuote = "00000000-0000-4000-8000-000000000012";

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;
    create table crm_jobs(id uuid primary key, created_at timestamptz default now(), status text default 'new', customer_name text default 'Ada', phone text, email text, meta jsonb default '{}');
    create table crm_quotes(id uuid primary key, job_id uuid, created_at timestamptz default now(), status text default 'draft',
      quote_number text default '805-100', customer_name text, meta jsonb default '{}', sent_at timestamptz, sent_via text,
      sold_at timestamptz, signed_at timestamptz, approved_at timestamptz, ordered_at timestamptz, received_at timestamptz,
      installed_at timestamptz, archived_at timestamptz, manufacturer_order_ref text, manufacturer_order_url text);
    create table crm_quote_bookkeeping_entries(id uuid default gen_random_uuid(), job_id uuid, quote_id uuid,
      sold_date date, manufacturer_order_ref text, manufacturer_order_url text);
  `);
  await db.exec(readFileSync("supabase/migrations/20261128223000_crm_staff_alerts.sql", "utf8"));
  await db.exec(readFileSync("supabase/migrations/20261129180000_crm_staff_escalations.sql", "utf8"));
  await db.exec(readFileSync("supabase/migrations/20261129203000_crm_staff_text_policy.sql", "utf8"));
});
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`truncate crm_staff_alerts, crm_quotes, crm_jobs, crm_quote_bookkeeping_entries, crm_staff_alert_verifications;
    insert into crm_jobs(id, phone, created_at) values('${job}', '8055550100', now()-interval '30 hours');
    insert into crm_quotes(id, job_id) values('${quote}', '${job}');`);
});

const enqueue = (jobId = job, quoteId = quote, kind = "quote_not_sent_24h") => db.query("select id from enqueue_crm_staff_escalation($1::jsonb)", [JSON.stringify({
  job_id: jobId, quote_id: quoteId, open_hours: 30, customer: "Ada", job_number: "805-100", missing: ["quote not sent"],
  event_type: kind, from_bot: "test", dedupe_key: `${jobId}:${kind}`,
})]);

it("keeps an already-sent reminder blocked after the old 23 hour window", async () => {
  await db.exec(`insert into crm_staff_alerts(status, customer, job_number, missing, from_bot, event_type, dedupe_key, job_id, quote_id, open_hours, sent_at, twilio_sids, created_at)
    values('sent', 'Ada', '805-100', array['quote not sent'], 'old', 'quote_not_sent_24h', 'already-sent', '${job}', '${quote}', 24, now()-interval '48 hours', array['SM1','SM2'], now()-interval '48 hours')`);
  expect((await enqueue()).rows).toHaveLength(0);
});

it("blocks a new unsent job for a customer who was already reminded on another job with the same phone", async () => {
  await db.exec(`insert into crm_staff_alerts(status, customer, job_number, missing, from_bot, event_type, dedupe_key, job_id, quote_id, open_hours, sent_at, twilio_sids)
    values('sent', 'Ada', '805-100', array['quote not sent'], 'old', 'quote_not_sent_24h', 'sent-phone', '${job}', '${quote}', 24, now(), array['SM1','SM2']);
    insert into crm_jobs(id, phone) values('${other}', '(805) 555-0100');
    insert into crm_quotes(id, job_id, status) values('${otherQuote}', '${other}', 'draft')`);
  expect((await enqueue(other, otherQuote)).rows).toHaveLength(0);
});

it("still queues one reminder for a different customer and will not queue it twice", async () => {
  await db.exec(`insert into crm_jobs(id, phone) values('${other}', '8055550199');
    insert into crm_quotes(id, job_id) values('${otherQuote}', '${other}')`);
  expect((await enqueue(other, otherQuote)).rows).toHaveLength(1);
  await db.exec("update crm_staff_alerts set created_at = now() - interval '48 hours', sent_at = now() - interval '48 hours', status = 'sent', twilio_sids = array['SM1','SM2']");
  expect((await enqueue(other, otherQuote)).rows).toHaveLength(0);
});
