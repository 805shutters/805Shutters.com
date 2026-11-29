import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const db = new PGlite();
const triggerFunctions = [
  "crm_capture_installer_revision",
  "crm_fulfillment_scope_event",
  "crm_task_business_event",
];
const signature = "public.crm_create_commission_payment_batch(text,date,date,numeric,text,text,jsonb,jsonb)";
const migration = readFileSync("supabase/migrations/20261129150100_crm_function_execution_guards.sql", "utf8");
const original = readFileSync("supabase/migrations/20260621010000_create_partner_payment_allocations.sql", "utf8");
const functionSql = original.match(/create or replace function public\.crm_create_commission_payment_batch\([\s\S]*?\$\$;/)?.[0];
const blockedRoles = ["anon", "authenticated", "bot_crm_writer", "bot_quote_builder", "bot_fetch_readonly"];
const quoteFunctions = [
  ["is_805_crm_user()", "select public.is_805_crm_user() as allowed"],
  ["is_805_sales_quote(uuid)", "select public.is_805_sales_quote('00000000-0000-4000-8000-000000000002') as allowed"],
  ["is_805_sales_quote_line_item(uuid)", "select public.is_805_sales_quote_line_item('00000000-0000-4000-8000-000000000003') as allowed"],
  ["next_quote_number(text)", "select public.next_quote_number('805') as number"],
] as const;
function existingFunction(file: string, name: string) {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf8");
  const definition = sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`))?.[0];
  if (!definition) throw new Error(`Missing function fixture: ${name}`);
  return definition;
}
const quoteMigration = "20260624093000_port_sales_quote_builder_to_805.sql";
const feedbackCall = `select * from public.claim_crm_feedback_request(
  '00000000-0000-4000-8000-000000000004', 1, 'permission-test', '805')`;
const call = `select public.crm_create_commission_payment_batch(
  'mike', '2026-11-28', '2026-11-01', 10, 'permission test', 'test@example.invalid', '{}',
  '[{"source":"quote","item_key":"permission-test","customer_name":"Test","amount":10}]'
) as id`;

beforeAll(async () => {
  if (!functionSql) throw new Error("Commission function fixture was not found.");
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create role bot_crm_writer nologin;
    create role bot_quote_builder nologin;
    create role bot_fetch_readonly nologin;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create table crm_profiles (id uuid, active boolean, email text);
    insert into crm_profiles values ('00000000-0000-4000-8000-000000000001', true, '805shutters@gmail.com');
    create table sales_quotes (id uuid, account_id uuid);
    insert into sales_quotes values ('00000000-0000-4000-8000-000000000002', '72ccf12a-11c0-4261-8ad0-31af8ad0bbfb');
    create table sales_quote_line_items (id uuid, quote_id uuid);
    insert into sales_quote_line_items values ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002');
    create function allocate_805_quote_id(text) returns text language sql as $$ select '805-TEST'::text $$;
    create table crm_feedback_requests (
      id uuid, revision integer, company_scope text, status text,
      hermes_claim_token uuid, hermes_claimed_at timestamptz, hermes_claimed_by text
    );
    insert into crm_feedback_requests (id, revision, company_scope, status)
      values ('00000000-0000-4000-8000-000000000004', 1, '805', 'implementation_approved');
    ${existingFunction(quoteMigration, "is_805_crm_user")}
    ${existingFunction(quoteMigration, "is_805_sales_quote")}
    ${existingFunction(quoteMigration, "is_805_sales_quote_line_item")}
    ${existingFunction("20261114200000_new_quote_ids_and_side_marks.sql", "next_quote_number")}
    ${existingFunction("20260727213644_scope_crm_feedback_to_805.sql", "claim_crm_feedback_request")}
    grant execute on function claim_crm_feedback_request(uuid,integer,text,text) to anon, authenticated, service_role;
    alter table sales_quote_line_items enable row level security;
    grant select on sales_quote_line_items to authenticated;
    create policy fixture_quote_read on sales_quote_line_items for select to authenticated
      using (is_805_crm_user() and is_805_sales_quote(quote_id));
    create table public.crm_commission_payments (
      id uuid primary key default gen_random_uuid(), recipient text, paid_on date,
      period_month date, amount numeric, note text, created_by_email text, meta jsonb
    );
    create table public.crm_commission_payment_allocations (
      payment_id uuid references public.crm_commission_payments(id), recipient text,
      source text, quote_id uuid, bookkeeping_entry_id uuid, job_id uuid,
      item_key text, customer_name text, closed_at date, amount numeric,
      period_month date, meta jsonb
    );
    ${functionSql}
    grant execute on function ${signature} to anon, authenticated, service_role;
  `);
  // Reproduce the live exposure, including inheritance through PUBLIC.
  for (const role of blockedRoles) {
    const before = await db.query<{ allowed: boolean }>(
      "select has_function_privilege($1, $2, 'EXECUTE') as allowed", [role, signature],
    );
    expect(before.rows[0]?.allowed).toBe(true);
  }
  await db.exec(migration);
});

afterAll(() => db.close());

it.each(blockedRoles)("denies %s before the commission function can write", async (role) => {
  await db.exec(`set role ${role}`);
  try {
    await expect(db.query(call)).rejects.toThrow(/permission denied for function/);
  } finally {
    await db.exec("reset role");
  }
  expect((await db.query("select id from crm_commission_payments")).rows).toEqual([]);
  expect((await db.query("select payment_id from crm_commission_payment_allocations")).rows).toEqual([]);
});

it("preserves the server's atomic payment and allocation path without enabling bot logins", async () => {
  // Reapplying the permission change is safe.
  await db.exec(migration);
  await db.exec("set role service_role");
  let id: string | undefined;
  try {
    id = (await db.query<{ id: string }>(call)).rows[0]?.id;
  } finally {
    await db.exec("reset role");
  }
  expect(id).toBeTruthy();
  const rows = await db.query(`select p.id, p.amount::text, a.payment_id
    from crm_commission_payments p join crm_commission_payment_allocations a on a.payment_id = p.id`);
  expect(rows.rows).toEqual([{ id, amount: "10", payment_id: id }]);
  const roles = await db.query<{ rolcanlogin: boolean }>(
    "select rolcanlogin from pg_roles where rolname in ('bot_crm_writer','bot_quote_builder','bot_fetch_readonly')",
  );
  expect(roles.rows).toHaveLength(3);
  expect(roles.rows.every((role) => !role.rolcanlogin)).toBe(true);
});

it.each(["anon", "bot_crm_writer", "bot_quote_builder", "bot_fetch_readonly"])(
  "denies %s access to quote helpers that previously inherited PUBLIC execution", async (role) => {
    await db.exec(`set role ${role}`);
    try {
      for (const [, query] of quoteFunctions) await expect(db.query(query)).rejects.toThrow(/permission denied for function/);
    } finally {
      await db.exec("reset role");
    }
  },
);

it("preserves authenticated quote helpers and their authentication checks", async () => {
  await db.exec("set role authenticated");
  try {
    await expect(db.query("select next_quote_number('805')")).rejects.toThrow(/authentication is required/);
    expect((await db.query("select id from sales_quote_line_items")).rows).toEqual([]);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", ["00000000-0000-4000-8000-000000000001"]);
    expect((await db.query("select id from sales_quote_line_items")).rows).toEqual([{ id: "00000000-0000-4000-8000-000000000003" }]);
    for (const [, query] of quoteFunctions.slice(0, 3)) {
      expect((await db.query(query)).rows).toEqual([{ allowed: true }]);
    }
    expect((await db.query(quoteFunctions[3][1])).rows).toEqual([{ number: "805-TEST" }]);
    await expect(db.query("select next_quote_number('OTHER')")).rejects.toThrow(/Only the 805 quote prefix/);
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
});

it("locks the commission function and leaves the three trigger functions executable", () => {
  const executable = migration.replace(/--.*$/gm, "");
  expect(executable).toContain("revoke all on function public.crm_create_commission_payment_batch(");
  expect(executable).toContain("from public, anon, authenticated");
  expect(executable).toContain("grant execute on function public.crm_create_commission_payment_batch(");
  expect(executable).toContain("to service_role");
  expect(executable).toContain("revoke all on function public.claim_crm_feedback_request(uuid, integer, text, text)");
  for (const name of triggerFunctions) expect(executable).not.toContain(name);
  for (const file of [
    "20260905011000_crm_owned_actions_and_report_history.sql",
    "20260905020000_crm_fulfillment_and_service_visits.sql",
  ]) {
    const sql = readFileSync(`supabase/migrations/${file}`, "utf8");
    for (const name of triggerFunctions) {
      if (!sql.includes(`function public.${name}()`)) continue;
      expect(sql).toContain(`function public.${name}() returns trigger`);
      expect(sql).toContain(`execute function public.${name}()`);
    }
  }
});

it.each(blockedRoles)("denies %s a feedback claim without changing the lease", async (role) => {
  await db.exec(`set role ${role}`);
  try {
    await expect(db.query(feedbackCall)).rejects.toThrow(/permission denied for function/);
  } finally {
    await db.exec("reset role");
  }
  expect((await db.query("select hermes_claim_token from crm_feedback_requests")).rows).toEqual([{ hermes_claim_token: null }]);
});

it("preserves server feedback claims and server execution of quote helpers", async () => {
  for (const [fn] of quoteFunctions) {
    const result = await db.query<{ allowed: boolean }>("select has_function_privilege('service_role', $1, 'EXECUTE') as allowed", [`public.${fn}`]);
    expect(result.rows[0]?.allowed).toBe(true);
  }
  await db.exec("set role service_role");
  try {
    const result = await db.query<{ hermes_claim_token: string; hermes_claimed_by: string }>(feedbackCall);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.hermes_claim_token).toBeTruthy();
    expect(result.rows[0]?.hermes_claimed_by).toBe("permission-test");
  } finally {
    await db.exec("reset role");
  }
});
