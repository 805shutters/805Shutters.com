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
      sold_at timestamptz,
      signed_at timestamptz,
      customer_signature text,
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
    create table public.sales_805_appointments (
      id uuid primary key, customer_name text, status text,
      account_id uuid default '72ccf12a-11c0-4261-8ad0-31af8ad0bbfb', created_at timestamptz default now()
    );
  `);
  await db.exec(migration);
  await db.exec(`alter table public.crm_jobs add column status text default 'new', add column appointment_start timestamptz, add column created_at timestamptz default now();`);
  await db.exec(readFileSync("supabase/migrations/20261129145902_concierge_delivery_reliability.sql", "utf8"));
  await db.exec("select set_config('request.jwt.claim.role', 'service_role', false)");
}, 30000);

beforeEach(async () => {
  await db.exec("reset role");
  await db.exec("select set_config('request.jwt.claim.role', 'service_role', false)");
  await db.exec(`
    truncate public.crm_concierge_agents, public.crm_concierge_webhook_outbox, public.crm_quotes, public.crm_calendar_events, public.crm_jobs, public.sales_805_appointments cascade;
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


it("records missing configuration on every waiting row without consuming attempts", async () => {
  await addJob(); await addEvent(EVENT, "sales_consult", "scheduled");
  expect((await db.query("select crm_concierge_configuration_block('Missing CONCIERGE_MANAGER_WEBHOOK_SECRET') n")).rows).toEqual([{ n: 1 }]);
  expect((await db.query("select status,attempts,last_error from crm_concierge_webhook_outbox")).rows).toEqual([
    { status: "pending", attempts: 0, last_error: "Missing CONCIERGE_MANAGER_WEBHOOK_SECRET" },
  ]);
});

it("fences separate appointment deliveries for one customer, and reuses its agent", async () => {
  await addJob(); await addEvent(EVENT, "sales_consult", "scheduled");
  await addEvent("10000000-0000-4000-8000-000000000011", "sales_consult", "scheduled");
  const { rows } = await db.query<{ id: string; lease_token: string }>("select * from crm_concierge_webhook_claim(2)");
  const acquire = (row: typeof rows[number]) => db.query<{ result: { acquired: boolean; agent_id: string | null } }>(
    "select crm_concierge_customer_acquire($1,$2,'805:pat garcia') result", [row.id, row.lease_token]);
  expect((await acquire(rows[0])).rows[0].result.acquired).toBe(true);
  expect((await acquire(rows[1])).rows[0].result.acquired).toBe(false);
  expect((await db.query("select crm_concierge_delivery_finish($1,$2,'sent',null,null,'agent-pat') ok", [rows[0].id,rows[0].lease_token])).rows).toEqual([{ ok: true }]);
  expect((await acquire(rows[1])).rows[0].result).toEqual({ acquired: true, agent_id: "agent-pat" });
});

it("rejects expired completion and backs off before reclaiming retry rows", async () => {
  await addJob(); await addEvent(EVENT, "sales_consult", "scheduled");
  const row = (await db.query<{ id: string; lease_token: string }>("select * from crm_concierge_webhook_claim(1)")).rows[0];
  await db.query("select crm_concierge_customer_acquire($1,$2,'805:pat garcia')", [row.id,row.lease_token]);
  await db.exec("update crm_concierge_webhook_outbox set lease_expires_at=now()-interval '1 second'; update crm_concierge_agents set lease_expires_at=now()-interval '1 second'");
  expect((await db.query("select crm_concierge_delivery_finish($1,$2,'sent',null,null,'wrong-agent') ok",[row.id,row.lease_token])).rows).toEqual([{ok:false}]);
  const next = (await db.query<{ id: string; lease_token: string }>("select * from crm_concierge_webhook_claim(1)")).rows[0];
  expect(next.lease_token).not.toBe(row.lease_token);
  await db.query("select crm_concierge_customer_acquire($1,$2,'805:pat garcia')", [next.id,next.lease_token]);
  await db.query("select crm_concierge_delivery_finish($1,$2,'retry','HTTP 503',now()+interval '4 minutes',null)",[next.id,next.lease_token]);
  expect((await db.query("select * from crm_concierge_webhook_claim(1)")).rows).toHaveLength(0);
  expect((await db.query("select agent_id from crm_concierge_agents")).rows).toEqual([{agent_id:null}]);
});

it("backfill previews appointments and sold jobs without writes, excludes existing agents, and applies idempotently", async () => {
  await addJob(); await addEvent(EVENT, "measure", "scheduled");
  await db.query("insert into crm_jobs(id,customer_name,status) values ('20000000-0000-4000-8000-000000000001','Sold Customer','sold'), ('20000000-0000-4000-8000-000000000002','Kane','sold')");
  await db.query("select crm_concierge_register_existing('805:kane','calendar-kane')");
  const before = (await db.query("select * from crm_concierge_webhook_outbox")).rows;
  const { rows } = await db.query<{ customer_key: string; event_id: string }>("select * from crm_concierge_backfill_candidates()");
  expect(rows.map(r=>r.customer_key)).toEqual(['805:pat garcia','805:sold customer']);
  expect((await db.query("select * from crm_concierge_webhook_outbox")).rows).toEqual(before);
  for (const row of rows) {
    expect((await db.query("select crm_concierge_backfill_enqueue($1) ok",[row.event_id])).rows).toEqual([{ok:true}]);
    expect((await db.query("select crm_concierge_backfill_enqueue($1) ok",[row.event_id])).rows).toEqual([{ok:false}]);
  }
  expect((await db.query("select count(*)::int n from crm_concierge_webhook_outbox")).rows).toEqual([{n:2}]);
});

it("keeps reconciliation functions and registry inaccessible to public roles", async () => {
  for (const role of ['anon','authenticated']) {
    expect((await db.query(`select has_table_privilege('${role}','crm_concierge_agents','SELECT') allowed`)).rows).toEqual([{allowed:false}]);
    expect((await db.query(`select has_function_privilege('${role}','crm_concierge_register_existing(text,text)','EXECUTE') allowed`)).rows).toEqual([{allowed:false}]);
    expect((await db.query(`select has_function_privilege('${role}','crm_concierge_backfill_enqueue(uuid)','EXECUTE') allowed`)).rows).toEqual([{allowed:false}]);
  }
});

it("includes legacy 805 appointments and signed quotes, excluding cancellations and deleted quotes", async () => {
  await addJob();
  await db.query("insert into crm_quotes(id,job_id,status,signed_at) values($1,$2,'draft',now())", [QUOTE,JOB]);
  await db.exec(`insert into sales_805_appointments(id,customer_name,status) values
    ('30000000-0000-4000-8000-000000000001','Legacy Customer','scheduled'),
    ('30000000-0000-4000-8000-000000000002','Canceled Customer','cancelled'),
    ('30000000-0000-4000-8000-000000000003','Pat Garcia','completed')`);
  const rows = (await db.query("select customer_key,source_type from crm_concierge_backfill_candidates()")).rows;
  expect(rows).toEqual([
    {customer_key:'805:legacy customer',source_type:'sales_appointment'},
    {customer_key:'805:pat garcia',source_type:'sales_appointment'},
  ]);
  await db.exec("delete from sales_805_appointments");
  expect((await db.query("select customer_key,source_type from crm_concierge_backfill_candidates()")).rows)
    .toEqual([{customer_key:'805:pat garcia',source_type:'job'}]);
  await db.exec(`update crm_quotes set meta='{"deleted_at":"2026-11-29"}'::jsonb`);
  expect((await db.query("select * from crm_concierge_backfill_candidates()")).rows).toEqual([]);
  await db.exec(`update crm_quotes set meta='{}'::jsonb,status='archived'`);
  expect((await db.query("select * from crm_concierge_backfill_candidates()")).rows).toEqual([]);
});
