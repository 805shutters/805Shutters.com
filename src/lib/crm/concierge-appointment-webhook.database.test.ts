import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

const db = new PGlite();
const migration = readFileSync("supabase/migrations/20261129003000_crm_concierge_appointment_webhook.sql", "utf8");

const JOB = "10000000-0000-4000-8000-000000000001";
const QUOTE = "10000000-0000-4000-8000-000000000002";
const EVENT = "10000000-0000-4000-8000-000000000010";
const START = "2026-07-15T17:00:00Z";
const END = "2026-07-15T18:00:00Z";

beforeAll(async () => {
  await db.exec(`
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
      id uuid primary key,
      created_at timestamptz not null default now(),
      job_id uuid not null references public.crm_jobs(id),
      quote_number text,
      status text not null default 'draft',
      customer_name text,
      side_mark text,
      archived_at timestamptz,
      meta jsonb not null default '{}'::jsonb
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
  `);
  await db.exec(migration);
  await db.exec("select set_config('request.jwt.claim.role', 'service_role', false)");
}, 30000);

beforeEach(async () => {
  await db.exec("reset role");
  await db.exec("select set_config('request.jwt.claim.role', 'service_role', false)");
  await db.exec(`
    truncate public.crm_concierge_webhook_outbox, public.crm_quotes, public.crm_calendar_events, public.crm_jobs cascade;
  `);
});

afterAll(() => db.close());

async function quoteRows() {
  const result = await db.query("select id, job_id, quote_number, side_mark, status from public.crm_quotes order by id");
  return result.rows;
}

function addJob() {
  return db.query(
    "insert into public.crm_jobs (id, customer_name, phone, city) values ($1, 'Pat Garcia', '8055550100', 'Ventura')",
    [JOB],
  );
}

function addEvent(id: string, eventType: string, status: string) {
  return db.query(
    `insert into public.crm_calendar_events (id, job_id, title, event_type, status, start_at, end_at)
     values ($1, $2, 'Visit', $3, $4, $5, $6)`,
    [id, JOB, eventType, status, START, END],
  );
}

it("enqueues a sales consultation and leaves an existing quote unchanged", async () => {
  await addJob();
  await db.query(
    `insert into public.crm_quotes (id, job_id, quote_number, side_mark, status, customer_name)
     values ($1, $2, '805-K7M', 'Garcia 805-K7M', 'draft', 'Pat Garcia')`,
    [QUOTE, JOB],
  );
  const before = await quoteRows();
  await addEvent(EVENT, "sales_consult", "scheduled");
  const claimed = await db.query<{ id: string; lease_token: string }>(
    "select id, lease_token from public.crm_concierge_webhook_claim(10)",
  );
  await db.query(
    "select public.crm_concierge_webhook_finish($1::uuid, $2::uuid, 'sent', null, null)",
    [claimed.rows[0]!.id, claimed.rows[0]!.lease_token],
  );
  expect(await quoteRows()).toEqual(before);
  expect((await db.query("select count(*)::int n from public.crm_quotes")).rows[0]).toEqual({ n: 1 });
});

it("does not enqueue or change quotes for an install or a canceled consultation", async () => {
  await addJob();
  await addEvent(EVENT, "install", "scheduled");
  await addEvent("10000000-0000-4000-8000-000000000012", "sales_consult", "canceled");
  await addEvent("10000000-0000-4000-8000-000000000013", "measure", "scheduled");
  await addEvent("10000000-0000-4000-8000-000000000014", "block", "scheduled");
  await addEvent("10000000-0000-4000-8000-000000000015", "follow_up", "scheduled");
  expect((await db.query("select count(*)::int n from public.crm_concierge_webhook_outbox")).rows[0]).toEqual({ n: 0 });
  expect(await quoteRows()).toEqual([]);
  expect((await db.query<{ qualifies: boolean }>(
    "select public.crm_concierge_appointment_qualifies('sales_consult', 'scheduled') qualifies",
  )).rows[0]!.qualifies).toBe(true);
});

it("enqueues one outbox row when the same consultation is inserted twice", async () => {
  await addJob();
  await addEvent(EVENT, "sales_consult", "scheduled");
  await db.query("delete from public.crm_calendar_events where id = $1", [EVENT]);
  await addEvent(EVENT, "sales_consult", "scheduled");
  expect((await db.query("select count(*)::int n from public.crm_concierge_webhook_outbox")).rows[0]).toEqual({ n: 1 });
  expect(await quoteRows()).toEqual([]);
});

it("still saves the calendar row when the outbox insert fails", async () => {
  await addJob();
  await db.exec(`
    alter table public.crm_concierge_webhook_outbox
      add constraint crm_concierge_webhook_outbox_block_new check (false) not valid
  `);
  try {
    await addEvent(EVENT, "sales_consult", "scheduled");
    expect((await db.query("select id from public.crm_calendar_events where id = $1", [EVENT])).rows).toHaveLength(1);
    expect((await db.query("select count(*)::int n from public.crm_concierge_webhook_outbox")).rows[0]).toEqual({ n: 0 });
    expect(await quoteRows()).toEqual([]);
  } finally {
    await db.exec("alter table public.crm_concierge_webhook_outbox drop constraint crm_concierge_webhook_outbox_block_new");
  }
});

it("claims a row once, releases an expired lease, and stops after a successful send", async () => {
  await addJob();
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
  expect(await quoteRows()).toEqual([]);
});
