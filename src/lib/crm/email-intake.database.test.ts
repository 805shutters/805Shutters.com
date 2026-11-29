import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create function public.set_updated_at()
    returns trigger language plpgsql as $$
    begin
      new.updated_at = now();
      return new;
    end;
    $$;
    create table public.crm_shipping_notices (
      id uuid primary key default gen_random_uuid(),
      manufacturer text not null,
      order_ref text not null,
      po_number text,
      ship_date date,
      ship_date_source text not null,
      mailbox_email text,
      gmail_message_id text,
      sent_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint crm_shipping_notices_manufacturer_check check (manufacturer in ('Norman', 'Onyx', 'Lotus')),
      constraint crm_shipping_notices_order_unique unique (manufacturer, order_ref)
    );
  `);
  await db.exec(readFileSync("supabase/migrations/20261129010000_crm_email_intake.sql", "utf8"));
});

afterAll(() => db.close());

it("keeps the intake log service-role only with a unique message id", async () => {
  await db.exec(`
    insert into public.crm_email_intake_events
      (message_id, event_type, job_number, http_status, applied, result, payload)
    values
      ('msg-1', 'ORDER_CONFIRMED', '805-0172', 200, true, '{"applied":true}', '{}');
  `);
  await expect(db.exec(`
    insert into public.crm_email_intake_events
      (message_id, event_type, http_status, applied, result, payload)
    values
      ('msg-1', 'COST', 200, false, '{}', '{}');
  `)).rejects.toThrow(/duplicate key|unique/i);
  const access = await db.query<{
    anon_read: boolean;
    service_insert: boolean;
    rls: boolean;
    forced: boolean;
  }>(`
    select
      has_table_privilege('anon', 'public.crm_email_intake_events', 'select') as anon_read,
      has_table_privilege('service_role', 'public.crm_email_intake_events', 'insert') as service_insert,
      relrowsecurity as rls,
      relforcerowsecurity as forced
    from pg_class
    where oid = 'public.crm_email_intake_events'::regclass
  `);
  expect(access.rows).toEqual([{ anon_read: false, service_insert: false, rls: true, forced: true }]);
});

it("adds carrier, tracking, and eta and allows a Sundance notice", async () => {
  const columns = await db.query<{ column_name: string }>(`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'crm_shipping_notices'
      and column_name in ('carrier', 'tracking', 'eta')
    order by column_name
  `);
  expect(columns.rows.map((row) => row.column_name)).toEqual(["carrier", "eta", "tracking"]);
  await db.exec(`
    insert into public.crm_shipping_notices
      (manufacturer, order_ref, ship_date, ship_date_source, carrier, tracking, eta)
    values
      ('Sundance', 'SUN-1', '2026-11-21', 'notice', 'UPS', '1Z', '2026-11-28');
  `);
  const saved = await db.query<{ carrier: string; tracking: string; eta: string }>(
    "select carrier, tracking, eta::text as eta from public.crm_shipping_notices where order_ref = 'SUN-1'",
  );
  expect(saved.rows).toEqual([{ carrier: "UPS", tracking: "1Z", eta: "2026-11-28" }]);
});
