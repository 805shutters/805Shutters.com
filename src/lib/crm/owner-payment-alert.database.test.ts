import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

const db = new PGlite();
const migration = readFileSync("supabase/migrations/20261130145948_owner_payment_alerts.sql", "utf8");

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create table public.crm_quote_bookkeeping_payments (
      id uuid primary key default gen_random_uuid(),
      quote_id uuid,
      job_id uuid,
      bookkeeping_entry_id uuid,
      payment_label text,
      payment_type text,
      amount numeric,
      external_source text,
      external_id text,
      meta jsonb
    );
    create table public.crm_stripe_allocations (ledger_payment_id uuid);
    create table public.crm_square_allocations (ledger_payment_id uuid);
    create table public.crm_stripe_alerts (
      id uuid primary key default gen_random_uuid(),
      payment_intent_id text,
      status text default 'queued'
    );
    create schema if not exists net;
    create table if not exists net.http_request_queue (
      id bigint generated always as identity primary key,
      url text not null,
      headers jsonb not null,
      body bytea
    );
    create or replace function net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer)
    returns bigint language plpgsql as $http$
    declare v_id bigint;
    begin
      insert into net.http_request_queue (url, headers, body)
      values (url, headers, convert_to(body::text, 'utf8')) returning id into v_id;
      return v_id;
    end $http$;
    create schema if not exists vault;
    create table vault.secrets (id bigint generated always as identity primary key, name text, decrypted_secret text, created_at timestamptz default now(), updated_at timestamptz default now());
    create view vault.decrypted_secrets as select * from vault.secrets;
  `);
  await db.exec(migration);
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  await db.exec("truncate public.crm_quote_bookkeeping_payments, public.crm_manual_payment_alerts, public.crm_stripe_alerts, net.http_request_queue, vault.secrets cascade");
});

async function posts() {
  const result = await db.query<{ body: string }>("select convert_from(body, 'utf8') body from net.http_request_queue order by id");
  return result.rows.map((row) => JSON.parse(row.body) as { kind: string; payment_id?: string; alert_id?: string });
}

async function insertPayment(paymentType: string, externalSource: string | null, meta: Record<string, unknown> = {}) {
  const result = await db.query<{ id: string }>(
    "insert into public.crm_quote_bookkeeping_payments (payment_type, external_source, amount, meta) values ($1, $2, 10, $3::jsonb) returning id",
    [paymentType, externalSource, JSON.stringify(meta)],
  );
  return result.rows[0].id;
}

it("queues one wake for a hand-entered check and ignores processor receipts", async () => {
  await db.exec(`
    insert into vault.secrets (name, decrypted_secret) values
      ('owner_payment_alert_url', 'https://www.805shutters.com/api/webhooks/owner-payment-alert'),
      ('owner_payment_alert_secret', 'fixture-secret');
  `);
  const checkId = await insertPayment("check", null);
  await insertPayment("cash", "payment_hub_cash");
  await insertPayment("check", "stripe");
  await insertPayment("cash", "square");
  await insertPayment("check", "mercury");
  await insertPayment("check", "mts_805_bookkeeping");
  await insertPayment("credit_card", "stripe");
  await insertPayment("check", null, { square_payment_id: "sq_1" });
  await db.query("update public.crm_quote_bookkeeping_payments set amount = 11 where id = $1", [checkId]);
  const queued = await db.query<{ payment_id: string; external_source: string | null }>(
    `select a.payment_id, p.external_source
     from public.crm_manual_payment_alerts a
     join public.crm_quote_bookkeeping_payments p on p.id = a.payment_id`,
  );
  expect(queued.rows).toHaveLength(2);
  expect(queued.rows).toEqual(expect.arrayContaining([
    { payment_id: checkId, external_source: null },
    expect.objectContaining({ external_source: "payment_hub_cash" }),
  ]));
  const wakes = await posts();
  expect(wakes.map((wake) => wake.kind)).toEqual(["manual", "manual"]);
  expect(wakes.map((wake) => wake.payment_id).sort()).toEqual(queued.rows.map((row) => row.payment_id).sort());
});

it("does not call out when the Vault secret is missing, and still keeps the receipt", async () => {
  const id = await insertPayment("cash", "");
  expect((await db.query("select id from public.crm_quote_bookkeeping_payments")).rows).toHaveLength(1);
  expect((await db.query("select payment_id from public.crm_manual_payment_alerts")).rows).toEqual([{ payment_id: id }]);
  expect(await posts()).toEqual([]);
});

it("wakes only the new Stripe alert row", async () => {
  await db.exec("insert into vault.secrets (name, decrypted_secret) values ('owner_payment_alert_url', 'https://www.805shutters.com/api/webhooks/owner-payment-alert'), ('owner_payment_alert_secret', 'fixture-secret')");
  const inserted = await db.query<{ id: string }>("insert into public.crm_stripe_alerts (payment_intent_id) values ('pi_new') returning id");
  await db.query("update public.crm_stripe_alerts set status = 'queued' where id = $1", [inserted.rows[0].id]);
  expect(await posts()).toEqual([{ kind: "stripe", alert_id: inserted.rows[0].id }]);
});
