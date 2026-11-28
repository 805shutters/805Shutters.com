import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

const db = new PGlite({ extensions: { pgcrypto } });
const migration = readFileSync("supabase/migrations/20261128210000_crm_concierge_appointment_webhook.sql", "utf8");

const JOB = "10000000-0000-4000-8000-000000000001";
const OTHER_JOB = "10000000-0000-4000-8000-000000000003";
const EVENT = "10000000-0000-4000-8000-000000000010";
const START = "2026-07-15T17:00:00Z";
const END = "2026-07-15T18:00:00Z";

beforeAll(async () => {
  await db.exec(`
    create schema if not exists extensions;
    create extension if not exists pgcrypto with schema extensions;
    create schema if not exists auth;
    create or replace function auth.role() returns text language sql as $$
      select current_setting('request.jwt.claim.role', true)
    $$;
    create or replace function public.is_805_crm_user() returns boolean language sql as $$ select false $$;
    create role anon;
    create role authenticated;
    create role service_role;
    create table public.crm_jobs (
      id uuid primary key,
      customer_name text not null,
      phone text not null default '',
      city text
    );
    create table public.crm_quotes (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      job_id uuid not null references public.crm_jobs(id),
      quote_number text,
      status text not null default 'draft',
      customer_name text,
      side_mark text,
      side_mark_overridden boolean,
      sent_at timestamptz,
      signed_at timestamptz,
      archived_at timestamptz,
      meta jsonb not null default '{}'::jsonb,
      quote_total numeric not null default 0,
      materials_cost numeric not null default 0,
      labor_cost numeric not null default 0,
      discount numeric not null default 0,
      tax numeric not null default 0,
      deposit_required numeric not null default 0,
      balance_due numeric not null default 0
    );
    create table public.crm_calendar_events (
      id uuid primary key,
      created_at timestamptz not null default now(),
      job_id uuid references public.crm_jobs(id),
      title text not null,
      event_type text not null,
      status text not null,
      start_at timestamptz not null,
      end_at timestamptz not null,
      meta jsonb not null default '{}'::jsonb
    );
    create table public.sales_quotes (
      id uuid primary key default gen_random_uuid(),
      quote_number text,
      customer_name text,
      customer_phone text,
      side_mark text,
      created_job_id uuid,
      archived_at timestamptz,
      created_at timestamptz not null default now(),
      status text not null default 'draft'
    );
    create table public.crm_issued_quote_ids (
      quote_number text primary key,
      issued_at timestamptz not null default now(),
      source text
    );
  `);
  const sideMarks = readFileSync("supabase/migrations/20261114200000_new_quote_ids_and_side_marks.sql", "utf8");
  await db.exec(sideMarks.slice(
    sideMarks.indexOf("create or replace function public.quote_customer_last_name"),
    sideMarks.indexOf("create or replace function public.allocate_805_quote_id"),
  ));
  await db.exec(readFileSync("supabase/migrations/20261124001422_qualify_quote_id_random_bytes.sql", "utf8"));
  await db.exec(migration);
  await db.exec("select set_config('request.jwt.claim.role', 'service_role', false)");
}, 30000);

beforeEach(async () => {
  await db.exec("reset role");
  await db.exec("select set_config('request.jwt.claim.role', 'service_role', false)");
  await db.exec(`
    truncate public.crm_concierge_webhook_outbox, public.crm_quotes, public.crm_calendar_events,
      public.sales_quotes, public.crm_issued_quote_ids, public.crm_jobs cascade;
  `);
});

afterAll(() => db.close());

async function counts() {
  const quotes = await db.query<{ n: number }>("select count(*)::int n from public.crm_quotes");
  const issued = await db.query<{ n: number }>("select count(*)::int n from public.crm_issued_quote_ids");
  const outbox = await db.query<{ n: number }>("select count(*)::int n from public.crm_concierge_webhook_outbox");
  return { quotes: quotes.rows[0]!.n, issued: issued.rows[0]!.n, outbox: outbox.rows[0]!.n };
}

function addJob(id: string, name: string, phone = "8055550100", city = "Ventura") {
  return db.query(
    "insert into public.crm_jobs (id, customer_name, phone, city) values ($1, $2, $3, $4)",
    [id, name, phone, city],
  );
}

function addEvent(id: string, eventType: string, status: string, jobId: string | null = JOB) {
  return db.query(
    `insert into public.crm_calendar_events (id, job_id, title, event_type, status, start_at, end_at)
     values ($1, $2, 'Visit', $3, $4, $5, $6)`,
    [id, jobId, eventType, status, START, END],
  );
}

async function ensure(eventId: string) {
  const result = await db.query<{ draft: Record<string, unknown> }>(
    "select public.crm_concierge_ensure_appointment_quote($1::uuid) draft",
    [eventId],
  );
  return result.rows[0]!.draft;
}

it("creates one draft quote with an appointment ID and side mark", async () => {
  await addJob(JOB, "Pat Garcia");
  await addEvent(EVENT, "sales_consult", "scheduled");
  const first = await ensure(EVENT);
  const second = await ensure(EVENT);
  const quote = (await db.query<{
    status: string;
    quote_number: string;
    side_mark: string;
    sent_at: string | null;
    signed_at: string | null;
    customer_name: string;
    meta: { createdVia?: string };
  }>("select status, quote_number, side_mark, sent_at, signed_at, customer_name, meta from public.crm_quotes")).rows[0]!;
  const issued = (await db.query<{ source: string }>("select source from public.crm_issued_quote_ids")).rows;
  const expectedSide = (await db.query<{ side: string }>(
    "select public.quote_side_mark($1, $2) side",
    ["Pat Garcia", quote.quote_number],
  )).rows[0]!.side;

  expect(quote.quote_number).toMatch(/^805-[ABCDEFGHJKMNPQRSTUVWXYZ123456789]{3}$/);
  expect(quote).toMatchObject({
    status: "draft",
    side_mark: expectedSide,
    sent_at: null,
    signed_at: null,
    customer_name: "Pat Garcia",
    meta: { createdVia: "appointment" },
  });
  expect(expectedSide).toBe(`Garcia ${quote.quote_number}`);
  expect(issued).toEqual([{ source: "appointment" }]);
  expect(first).toMatchObject({
    skipped: false,
    job_id: JOB,
    customer_name: "Pat Garcia",
    city: "Ventura",
    job_number: quote.quote_number,
    side_mark: expectedSide,
    event_type: "sales_consult",
    created: true,
    reused: false,
  });
  expect(first.quote_ids).toEqual([expect.any(String)]);
  expect(second).toMatchObject({ created: false, reused: true, job_number: quote.quote_number });
  expect(await counts()).toEqual({ quotes: 1, issued: 1, outbox: 1 });

  const staff = await db.query<{ draft: { created: boolean; job_number: string; quote_id: string } }>(
    "select public.crm_concierge_ensure_job_draft($1::uuid, 'crm_quote', '805@805shutters.com') draft",
    [JOB],
  );
  expect(staff.rows[0]!.draft).toMatchObject({ created: false, job_number: quote.quote_number });
  expect(await counts()).toEqual({ quotes: 1, issued: 1, outbox: 1 });
});

it("reuses an existing quote and an ID already issued for the customer", async () => {
  await addJob(JOB, "Pat Garcia");
  await db.query(
    `insert into public.crm_quotes (job_id, quote_number, status, customer_name, side_mark, side_mark_overridden)
     values ($1, '805-K7M', 'draft', 'Pat Garcia', 'Garcia 805-K7M', false)`,
    [JOB],
  );
  await db.query("insert into public.crm_issued_quote_ids (quote_number, source) values ('805-K7M', 'crm_quote')");
  await addEvent(EVENT, "sales_consult", "scheduled");
  const existing = await ensure(EVENT);
  expect(existing).toMatchObject({ created: false, reused: true, job_number: "805-K7M", side_mark: "Garcia 805-K7M" });
  expect(await counts()).toMatchObject({ quotes: 1, issued: 1 });

  await addJob(OTHER_JOB, "Pat Garcia", "8055550100", "Oxnard");
  const otherEvent = "10000000-0000-4000-8000-000000000011";
  await addEvent(otherEvent, "sales_consult", "rescheduled", OTHER_JOB);
  const reused = await ensure(otherEvent);
  const numbers = await db.query<{ job_id: string; quote_number: string; status: string; sent_at: string | null }>(
    "select job_id, quote_number, status, sent_at from public.crm_quotes order by created_at",
  );
  expect(reused).toMatchObject({ created: true, reused: true, job_number: "805-K7M", city: "Oxnard" });
  expect(numbers.rows.map((row) => row.quote_number)).toEqual(["805-K7M", "805-K7M"]);
  expect(numbers.rows.every((row) => row.status === "draft" && row.sent_at == null)).toBe(true);
  expect(await counts()).toMatchObject({ quotes: 2, issued: 1 });
});

it("does not enqueue or draft an install or a canceled consultation", async () => {
  await addJob(JOB, "Pat Garcia");
  await addEvent(EVENT, "install", "scheduled");
  await addEvent("10000000-0000-4000-8000-000000000012", "sales_consult", "canceled");
  await addEvent("10000000-0000-4000-8000-000000000013", "sales_consult", "cancelled");
  await addEvent("10000000-0000-4000-8000-000000000014", "measure", "scheduled");
  await addEvent("10000000-0000-4000-8000-000000000015", "block", "scheduled");
  await addEvent("10000000-0000-4000-8000-000000000016", "follow_up", "scheduled");
  expect((await counts()).outbox).toBe(0);
  const skipped = await ensure(EVENT);
  expect(skipped.skipped).toBe(true);
  expect(await counts()).toEqual({ quotes: 0, issued: 0, outbox: 0 });
  expect((await db.query<{ qualifies: boolean }>(
    "select public.crm_concierge_appointment_qualifies('sales_consult', 'scheduled') qualifies",
  )).rows[0]!.qualifies).toBe(true);
});

it("enqueues one outbox row when the same consultation is inserted twice", async () => {
  await addJob(JOB, "Pat Garcia");
  await addEvent(EVENT, "sales_consult", "scheduled");
  await db.query("delete from public.crm_calendar_events where id = $1", [EVENT]);
  await addEvent(EVENT, "sales_consult", "scheduled");
  expect((await counts()).outbox).toBe(1);
});

it("still saves the calendar row when the outbox insert fails", async () => {
  await addJob(JOB, "Pat Garcia");
  await db.exec(`
    alter table public.crm_concierge_webhook_outbox
      add constraint crm_concierge_webhook_outbox_block_new check (false) not valid
  `);
  try {
    await addEvent(EVENT, "sales_consult", "scheduled");
    const saved = await db.query("select id from public.crm_calendar_events where id = $1", [EVENT]);
    expect(saved.rows).toHaveLength(1);
    expect((await counts()).outbox).toBe(0);
  } finally {
    await db.exec("alter table public.crm_concierge_webhook_outbox drop constraint crm_concierge_webhook_outbox_block_new");
  }
});

it("claims a row once, releases an expired lease, and stops after a successful send", async () => {
  await addJob(JOB, "Pat Garcia");
  await addEvent(EVENT, "sales_consult", "complete");
  const first = await db.query<{ id: string; attempts: number; lease_expires_at: string }>(
    "select id, attempts, lease_expires_at from public.crm_concierge_webhook_claim(10)",
  );
  expect(first.rows).toHaveLength(1);
  expect(first.rows[0]!.attempts).toBe(1);
  const leaseMs = Date.parse(first.rows[0]!.lease_expires_at) - Date.now();
  expect(leaseMs).toBeGreaterThan(70_000);
  expect(leaseMs).toBeLessThan(100_000);
  expect((await db.query("select id from public.crm_concierge_webhook_claim(10)")).rows).toHaveLength(0);

  await db.query(
    "update public.crm_concierge_webhook_outbox set lease_expires_at = now() - interval '1 second' where id = $1",
    [first.rows[0]!.id],
  );
  const second = await db.query<{ attempts: number; lease_token: string }>(
    "select attempts, lease_token from public.crm_concierge_webhook_claim(10)",
  );
  expect(second.rows[0]!.attempts).toBe(2);
  const finished = await db.query<{ ok: boolean }>(
    "select public.crm_concierge_webhook_finish($1::uuid, $2::uuid, 'sent', null, null) ok",
    [first.rows[0]!.id, second.rows[0]!.lease_token],
  );
  expect(finished.rows[0]!.ok).toBe(true);
  expect((await db.query("select status, sent_at is not null as sent from public.crm_concierge_webhook_outbox")).rows).toEqual([
    { status: "sent", sent: true },
  ]);
  expect((await db.query("select id from public.crm_concierge_webhook_claim(10)")).rows).toHaveLength(0);

  const flags = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(`
    select c.relrowsecurity, c.relforcerowsecurity
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'crm_concierge_webhook_outbox'
  `);
  expect(flags.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
});
