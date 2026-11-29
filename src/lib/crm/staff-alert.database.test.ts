import { afterAll, beforeAll, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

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
  `);
  await db.exec(readFileSync("supabase/migrations/20261128223000_crm_staff_alerts.sql", "utf8"));
  await db.exec(readFileSync("supabase/migrations/20261129000100_crm_staff_alert_customer_email.sql", "utf8"));
});

afterAll(() => db.close());

it("claims a due held alert once and keeps a future alert", async () => {
  await db.exec(`
    insert into public.crm_staff_alerts
      (status, customer, job_number, missing, from_bot, event_type, dedupe_key, deliver_at)
    values
      ('held', 'Ada', '805-100', array['color'], 'quote-bot', 'payment', 'due-key', now() - interval '1 minute'),
      ('held', 'Ada', '805-200', array['width'], 'quote-bot', 'payment', 'later-key', now() + interval '1 day');
  `);
  const first = await db.query<{ id: string; claim_token: string | null; lease_until: string | null }>(
    "select id, claim_token, lease_until from claim_due_crm_staff_alerts(10)",
  );
  expect(first.rows).toHaveLength(1);
  expect(first.rows[0]?.claim_token).toBeTruthy();
  expect(first.rows[0]?.lease_until).toBeTruthy();
  const second = await db.query("select id from claim_due_crm_staff_alerts(10)");
  expect(second.rows).toEqual([]);
  await db.exec("update crm_staff_alerts set lease_until = now() - interval '1 minute' where dedupe_key = 'due-key'");
  const retried = await db.query<{ claim_token: string | null }>("select claim_token from claim_due_crm_staff_alerts(10)");
  expect(retried.rows).toHaveLength(1);
  expect(retried.rows[0]?.claim_token).toBeTruthy();
  expect(retried.rows[0]?.claim_token).not.toBe(first.rows[0]?.claim_token);
  const stillHeld = await db.query("select id from claim_due_crm_staff_alerts(10)");
  expect(stillHeld.rows).toEqual([]);
  await db.exec(`
    update crm_staff_alerts
    set status = 'sent', sent_at = now(), twilio_sids = array['SM1'], lease_until = now() - interval '1 minute'
    where dedupe_key = 'due-key'
  `);
  expect((await db.query("select id from claim_due_crm_staff_alerts(10)")).rows).toEqual([]);
  const later = await db.query<{ claim_token: string | null }>("select claim_token from crm_staff_alerts where dedupe_key = 'later-key'");
  expect(later.rows[0]?.claim_token).toBeNull();
});

it("keeps the table service-role only with forced row level security", async () => {
  const access = await db.query<{
    anon_read: boolean;
    anon_claim: boolean;
    service_insert: boolean;
    service_claim: boolean;
    rls: boolean;
    forced: boolean;
  }>(`
    select
      has_table_privilege('anon', 'public.crm_staff_alerts', 'select') as anon_read,
      has_function_privilege('anon', 'public.claim_due_crm_staff_alerts(integer)', 'execute') as anon_claim,
      has_table_privilege('service_role', 'public.crm_staff_alerts', 'insert') as service_insert,
      has_function_privilege('service_role', 'public.claim_due_crm_staff_alerts(integer)', 'execute') as service_claim,
      relrowsecurity as rls,
      relforcerowsecurity as forced
    from pg_class
    where oid = 'public.crm_staff_alerts'::regclass
  `);
  expect(access.rows).toEqual([{
    anon_read: false,
    anon_claim: false,
    service_insert: true,
    service_claim: true,
    rls: true,
    forced: true,
  }]);
});

it("stores customer-email fields without requiring them on other alerts", async () => {
  await db.exec(`
    insert into public.crm_staff_alerts
      (status, customer, job_number, missing, from_bot, event_type, dedupe_key, sent_at, twilio_sids,
       email_message_id, email_thread_id, from_address, summary, reply_code, recipient_phones, email_subject)
    values
      ('sent', 'Ada', '805-300', array['response'], 'mail-bot', 'customer_email', 'email-key', now(), array['SM1'],
       '<customer-1@mail.example>', 'thread-1', 'ada@example.com', 'The color is wrong', 'K7Q2', array['+18055550101'], 'Shutter color');
  `);
  const saved = await db.query<{ from_address: string; reply_code: string; summary: string }>(
    "select from_address, reply_code, summary from crm_staff_alerts where dedupe_key = 'email-key'",
  );
  expect(saved.rows).toEqual([{ from_address: "ada@example.com", reply_code: "K7Q2", summary: "The color is wrong" }]);
  await expect(db.exec(`
    insert into public.crm_staff_alerts
      (status, customer, job_number, missing, from_bot, event_type, dedupe_key, sent_at, twilio_sids)
    values
      ('sent', 'Ada', '805-301', array['response'], 'mail-bot', 'customer_email', 'email-missing', now(), array['SM2']);
  `)).rejects.toThrow(/crm_staff_alerts_customer_email_shape/);
});

it("stores specialist_empty without an event-type allow list", async () => {
  await db.exec(`
    insert into public.crm_staff_alerts
      (status, customer, job_number, missing, from_bot, event_type, dedupe_key, sent_at, twilio_sids, summary)
    values
      ('sent', 'TEST', '805-TEST', array['go-live test'], 'codex-verify', 'specialist_empty', 'specialist-empty-key', now(), array['SM9'], 'specialist: Quoter'),
      ('sent', 'TEST', '805-TEST', array['go-live test'], 'codex-verify', 'specialist empty', 'specialist-empty-space-key', now(), array['SM9'], null);
  `);
  const saved = await db.query<{ event_type: string }>(
    "select event_type from crm_staff_alerts where dedupe_key like 'specialist-empty%' order by event_type",
  );
  expect(saved.rows.map((row) => row.event_type)).toEqual(["specialist empty", "specialist_empty"]);
});

it("keeps staff SMS replies service-role only and idempotent on the Twilio sid", async () => {
  await db.exec(`
    insert into public.crm_staff_alert_replies
      (twilio_message_sid, from_phone, reply_text, status, outcome)
    values
      ('SM-reply-1', '+18055550101', 'Thursday works', 'sent', 'Sent to Ada');
  `);
  await expect(db.exec(`
    insert into public.crm_staff_alert_replies
      (twilio_message_sid, from_phone, reply_text, status, outcome)
    values
      ('SM-reply-1', '+18055550101', 'Thursday works again', 'pending', '');
  `)).rejects.toThrow(/crm_staff_alert_replies_sid_key|duplicate key/);
  const access = await db.query<{ anon_read: boolean; service_insert: boolean; rls: boolean; forced: boolean }>(`
    select
      has_table_privilege('anon', 'public.crm_staff_alert_replies', 'select') as anon_read,
      has_table_privilege('service_role', 'public.crm_staff_alert_replies', 'insert') as service_insert,
      relrowsecurity as rls,
      relforcerowsecurity as forced
    from pg_class
    where oid = 'public.crm_staff_alert_replies'::regclass
  `);
  expect(access.rows).toEqual([{ anon_read: false, service_insert: true, rls: true, forced: true }]);
});
