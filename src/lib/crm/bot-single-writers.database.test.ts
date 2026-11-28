import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const db = new PGlite();
const migration = readFileSync("supabase/migrations/20261129140000_bot_single_writer_roles.sql", "utf8");

const tables = [
  "crm_jobs",
  "crm_calendar_events",
  "crm_shipping_notices",
  "crm_job_mts_install_links",
  "sales_805_appointments",
  "crm_quotes",
  "crm_quote_line_items",
  "crm_quote_designs",
  "sales_quotes",
  "sales_quote_line_items",
  "sales_quote_designs",
  "sales_quote_media",
  "mobile_quote_photos",
];

beforeAll(async () => {
  await db.exec("create role service_role nologin bypassrls;");
  for (const table of tables) {
    await db.exec(`
      create table public.${table} (
        id uuid primary key default gen_random_uuid(),
        customer_name text not null default 'n',
        phone text not null default '0',
        quote_number text not null default 'Q'
      );
      alter table public.${table} enable row level security;
      create policy ${table}_service_role on public.${table}
        for all to service_role using (true) with check (true);
      grant select, insert, update, delete on public.${table} to service_role;
    `);
  }
  await db.exec(migration);
}, 60000);

afterAll(() => db.close());

async function asRole<T>(role: string, run: () => Promise<T>) {
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec("reset role");
  }
}

async function fails(role: string, sql: string) {
  await expect(asRole(role, () => db.query(sql))).rejects.toThrow(/permission denied|row-level security/i);
}

it("keeps the bot roles nologin and leaves service_role able to write", async () => {
  const roles = await db.query<{ rolname: string; rolcanlogin: boolean; rolbypassrls: boolean }>(
    "select rolname, rolcanlogin, rolbypassrls from pg_roles where rolname like 'bot_%' order by rolname",
  );
  expect(roles.rows).toEqual([
    { rolname: "bot_crm_writer", rolcanlogin: false, rolbypassrls: false },
    { rolname: "bot_fetch_readonly", rolcanlogin: false, rolbypassrls: false },
    { rolname: "bot_quote_builder", rolcanlogin: false, rolbypassrls: false },
  ]);
  const members = await db.query(
    `select count(*)::int as n from pg_auth_members m
     join pg_roles r on r.oid = m.roleid
     where r.rolname like 'bot_%'`,
  );
  expect(members.rows[0]).toEqual({ n: 0 });
  const service = await asRole("service_role", () => db.query(
    "insert into public.crm_jobs (customer_name, phone) values ('kept', '1') returning customer_name",
  ));
  expect(service.rows).toEqual([{ customer_name: "kept" }]);
  const policy = await db.query(
    "select polname from pg_policy p join pg_class c on c.oid = p.polrelid where c.relname = 'crm_jobs' and polname = 'crm_jobs_service_role'",
  );
  expect(policy.rows).toHaveLength(1);
});

it("lets the writer change jobs and only read quotes", async () => {
  const inserted = await asRole("bot_crm_writer", () => db.query<{ customer_name: string }>(
    "insert into public.crm_jobs (customer_name, phone) values ('writer', '2') returning customer_name",
  ));
  expect(inserted.rows).toEqual([{ customer_name: "writer" }]);
  await asRole("bot_crm_writer", () => db.query("update public.crm_jobs set phone = '3' where customer_name = 'writer'"));
  await fails("bot_crm_writer", "delete from public.crm_jobs where customer_name = 'writer'");
  await fails("bot_crm_writer", "insert into public.sales_quotes (quote_number) values ('805-1')");
  await fails("bot_crm_writer", "update public.sales_quotes set quote_number = '805-2'");
  const read = await asRole("bot_crm_writer", async () => {
    await db.exec("reset role");
    await db.query("insert into public.sales_quotes (quote_number) values ('805-read')");
    await db.exec("set role bot_crm_writer");
    return db.query("select quote_number from public.sales_quotes where quote_number = '805-read'");
  });
  expect(read.rows).toEqual([{ quote_number: "805-read" }]);
});

it("lets the quote builder change quotes and only read jobs", async () => {
  const inserted = await asRole("bot_quote_builder", () => db.query(
    "insert into public.sales_quote_line_items (quote_number) values ('line') returning quote_number",
  ));
  expect(inserted.rows).toEqual([{ quote_number: "line" }]);
  await fails("bot_quote_builder", "insert into public.crm_jobs (customer_name, phone) values ('no', '4')");
  await fails("bot_quote_builder", "update public.crm_calendar_events set phone = '5'");
  await fails("bot_quote_builder", "delete from public.sales_quotes where quote_number = '805-read'");
  const jobs = await asRole("bot_quote_builder", () => db.query(
    "select customer_name from public.crm_jobs where customer_name = 'writer'",
  ));
  expect(jobs.rows).toEqual([{ customer_name: "writer" }]);
});

it("lets fetch select and blocks a later insert grant with row security", async () => {
  const rows = await asRole("bot_fetch_readonly", () => db.query(
    "select customer_name from public.crm_jobs where customer_name = 'writer'",
  ));
  expect(rows.rows).toEqual([{ customer_name: "writer" }]);
  await fails("bot_fetch_readonly", "insert into public.crm_jobs (customer_name, phone) values ('fetch', '6')");
  await fails("bot_fetch_readonly", "update public.sales_quotes set quote_number = 'fetch'");
  await db.exec("grant insert on public.crm_jobs to bot_fetch_readonly");
  try {
    await fails("bot_fetch_readonly", "insert into public.crm_jobs (customer_name, phone) values ('fetch', '7')");
  } finally {
    await db.exec("revoke insert on public.crm_jobs from bot_fetch_readonly");
  }
});

it("still reaches a public security-definer function, which is why the roles stay nologin", async () => {
  await db.exec(`
    create or replace function public.bot_single_writer_probe()
    returns void language plpgsql security definer set search_path = public as $$
    begin
      insert into public.crm_jobs (customer_name, phone) values ('probe', '8');
    end $$;
  `);
  await asRole("bot_fetch_readonly", () => db.query("select public.bot_single_writer_probe()"));
  const probe = await db.query("select count(*)::int as n from public.crm_jobs where customer_name = 'probe'");
  expect(probe.rows).toEqual([{ n: 1 }]);
});
