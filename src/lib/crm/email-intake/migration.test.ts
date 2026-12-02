import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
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
      constraint crm_shipping_notices_manufacturer_check check (manufacturer in ('Norman', 'Onyx', 'Lotus'))
    );
    create function public.set_updated_at()
    returns trigger language plpgsql as $$
    begin
      new.updated_at = now();
      return new;
    end;
    $$;
  `);
  await db.exec(readFileSync("supabase/migrations/20261129010000_crm_email_intake.sql", "utf8"));
  await db.exec(readFileSync("supabase/migrations/20261129020000_email_intake_invoice_payment.sql", "utf8"));
  await db.exec(readFileSync("supabase/migrations/20261202120000_email_intake_payment_void.sql", "utf8"));
});

afterAll(() => db.close());

it("allows INSTALL_INVOICE and PAYMENT after the email intake migration", async () => {
  const names = ["20261129010000_crm_email_intake.sql", "20261129020000_email_intake_invoice_payment.sql"];
  expect([...names].sort()).toEqual(names);
  await db.exec(`
    insert into public.crm_email_intake_events
      (message_id, event_type, http_status, applied, result, payload)
    values
      ('invoice-1', 'INSTALL_INVOICE', 200, true, '{}', '{}'),
      ('payment-1', 'PAYMENT', 200, true, '{}', '{}'),
      ('void-1', 'PAYMENT_VOID', 200, true, '{}', '{}');
  `);
  await expect(db.exec(`
    insert into public.crm_email_intake_events
      (message_id, event_type, http_status, applied, result, payload)
    values
      ('draft-1', 'DRAFT_QUOTE', 200, false, '{}', '{}');
  `)).rejects.toThrow(/check|violates/i);
});
