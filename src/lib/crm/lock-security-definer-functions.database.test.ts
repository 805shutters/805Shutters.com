import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const migrationName = "20261129150000_lock_security_definer_functions.sql";
const migration = readFileSync(`supabase/migrations/${migrationName}`, "utf8");
const db = new PGlite();

const commission = "public.crm_create_commission_payment_batch(text, date, date, numeric, text, text, jsonb, jsonb)";
const claim = "public.claim_crm_feedback_request(uuid, integer, text, text)";
const triggers = [
  "public.crm_capture_installer_revision()",
  "public.crm_fulfillment_scope_event()",
  "public.crm_task_business_event()",
] as const;

type GrantRow = {
  proname: string;
  anon: boolean;
  authenticated: boolean;
  service_role: boolean;
  public: boolean;
  proconfig: string[] | null;
};

let triggerGrantsBefore: GrantRow[] = [];

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create table public.crm_feedback_requests (id uuid primary key);
    create table public.crm_accountability_tasks (id int primary key, touched int not null default 0);
    create table public.crm_installer_forms (id int primary key, touched int not null default 0);
    create table public.crm_fulfillment_scopes (id int primary key, touched int not null default 0);
    create table public.trigger_calls (fn text not null);
    insert into public.crm_accountability_tasks (id) values (1);
    insert into public.crm_installer_forms (id) values (1);
    insert into public.crm_fulfillment_scopes (id) values (1);
    grant select, update on public.crm_accountability_tasks, public.crm_installer_forms, public.crm_fulfillment_scopes to anon, authenticated;

    create function public.crm_create_commission_payment_batch(
      p_recipient text, p_paid_on date, p_period_month date, p_amount numeric,
      p_note text, p_created_by_email text, p_meta jsonb, p_allocations jsonb
    ) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      return '00000000-0000-4000-8000-000000000001'::uuid;
    end $$;

    create function public.claim_crm_feedback_request(
      p_request_id uuid, p_revision integer, p_claimed_by text, p_company_scope text
    ) returns setof public.crm_feedback_requests
    language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      return;
    end $$;

    create function public.crm_capture_installer_revision()
    returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      insert into public.trigger_calls(fn) values ('crm_capture_installer_revision');
      return new;
    end $$;
    create trigger crm_capture_installer_revision
    after update on public.crm_installer_forms
    for each row execute function public.crm_capture_installer_revision();

    create function public.crm_fulfillment_scope_event()
    returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      insert into public.trigger_calls(fn) values ('crm_fulfillment_scope_event');
      return new;
    end $$;
    create trigger crm_fulfillment_scope_event
    after update on public.crm_fulfillment_scopes
    for each row execute function public.crm_fulfillment_scope_event();

    create function public.crm_task_business_event()
    returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      insert into public.trigger_calls(fn) values ('crm_task_business_event');
      return new;
    end $$;
    create trigger crm_task_business_event
    after update on public.crm_accountability_tasks
    for each row execute function public.crm_task_business_event();
  `);
  await db.exec(`
    grant execute on function ${commission} to public, anon, authenticated, service_role;
    revoke all on function ${claim} from public;
    grant execute on function ${claim} to anon, authenticated, service_role;
    grant execute on function ${triggers.join(", ")} to public, anon, authenticated, service_role;
  `);
  triggerGrantsBefore = (await grants()).filter((row) => row.proname !== "crm_create_commission_payment_batch" && row.proname !== "claim_crm_feedback_request");
  await db.exec(migration);
}, 30000);

afterAll(() => db.close());

function executableMigration() {
  return migration.replace(/--.*$/gm, "");
}

async function grants() {
  const result = await db.query<GrantRow>(`
    select p.proname,
           has_function_privilege('anon', p.oid, 'execute') as anon,
           has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
           has_function_privilege('service_role', p.oid, 'execute') as service_role,
           exists (
             select 1 from aclexplode(p.proacl) as acl
             where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
           ) as public,
           p.proconfig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'crm_create_commission_payment_batch',
        'claim_crm_feedback_request',
        'crm_capture_installer_revision',
        'crm_fulfillment_scope_event',
        'crm_task_business_event'
      )
    order by p.proname
  `);
  return result.rows;
}

async function asRole<T>(role: string, run: () => Promise<T>) {
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec("reset role");
  }
}

it("sorts after the bot roles and only revokes the two RPCs", () => {
  const names = readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort();
  expect(names).toContain(migrationName);
  expect(names.at(-1)).toBe("20261202120000_email_intake_payment_void.sql");
  expect(migrationName > "20261129140000_bot_single_writer_roles.sql").toBe(true);
  expect("20261129160000_bot_role_function_grants.sql" > migrationName).toBe(true);
  const executable = executableMigration();
  expect(executable).toContain(`revoke all on function ${commission}`);
  expect(executable).toContain("from public, anon, authenticated");
  expect(executable).toContain(`grant execute on function ${commission}`);
  expect(executable).toContain(`revoke all on function ${claim}`);
  expect(executable).toContain(`grant execute on function ${claim}`);
  expect(executable).toContain("to service_role");
  expect(executable).toContain("set search_path = public");
  expect(executable).toContain("crm_create_commission_payment_batch");
  expect(executable).toContain("claim_crm_feedback_request");
  expect(executable).not.toMatch(/crm_capture_installer_revision|crm_fulfillment_scope_event|crm_task_business_event/);
  expect(executable).not.toMatch(/\b(drop|truncate|insert|update|delete)\b/i);
  expect(executable).not.toMatch(/\balter\s+(table|role|schema)\b/i);
  expect(executable).not.toMatch(/password|login/i);
  expect(migration).toContain("crm_capture_installer_revision()");
  expect(migration).toContain("crm_fulfillment_scope_event()");
  expect(migration).toContain("crm_task_business_event()");
});

it("leaves the commission and feedback RPCs executable by service_role only", async () => {
  const rows = await grants();
  for (const name of ["claim_crm_feedback_request", "crm_create_commission_payment_batch"]) {
    expect(rows.find((row) => row.proname === name)).toMatchObject({
      anon: false,
      authenticated: false,
      service_role: true,
      public: false,
    });
  }
  const paid = await asRole("service_role", () => db.query<{ id: string }>(
    `select ${commission.split("(")[0]}('mike', '2026-11-29', '2026-11-01', 1, 'note', 'owner@example.com', '{}'::jsonb, '[]'::jsonb) as id`,
  ));
  expect(paid.rows).toEqual([{ id: "00000000-0000-4000-8000-000000000001" }]);
  await expect(asRole("anon", () => db.query(
    `select ${commission.split("(")[0]}('mike', '2026-11-29', '2026-11-01', 1, 'note', 'owner@example.com', '{}'::jsonb, '[]'::jsonb)`,
  ))).rejects.toThrow(/permission denied/i);
  await expect(asRole("authenticated", () => db.query(
    `select ${commission.split("(")[0]}('mike', '2026-11-29', '2026-11-01', 1, 'note', 'owner@example.com', '{}'::jsonb, '[]'::jsonb)`,
  ))).rejects.toThrow(/permission denied/i);
  const claimed = await asRole("service_role", () => db.query(
    "select * from public.claim_crm_feedback_request('00000000-0000-4000-8000-000000000002'::uuid, 1, 'worker', '805')",
  ));
  expect(claimed.rows).toEqual([]);
  await expect(asRole("anon", () => db.query(
    "select * from public.claim_crm_feedback_request('00000000-0000-4000-8000-000000000002'::uuid, 1, 'worker', '805')",
  ))).rejects.toThrow(/permission denied/i);
  await expect(asRole("authenticated", () => db.query(
    "select * from public.claim_crm_feedback_request('00000000-0000-4000-8000-000000000002'::uuid, 1, 'worker', '805')",
  ))).rejects.toThrow(/permission denied/i);
});

it("keeps trigger functions on their existing grants and still runs them", async () => {
  const rows = await grants();
  expect(rows.filter((row) => row.proname !== "claim_crm_feedback_request" && row.proname !== "crm_create_commission_payment_batch")).toEqual(triggerGrantsBefore);
  for (const row of triggerGrantsBefore) {
    expect(row).toMatchObject({ anon: true, authenticated: true, service_role: true, public: true });
    expect(row.proconfig?.some((setting) => setting.startsWith("search_path="))).toBe(true);
  }
  const rpcRows = rows.filter((row) => row.proname === "claim_crm_feedback_request" || row.proname === "crm_create_commission_payment_batch");
  expect(rpcRows.map((row) => row.proconfig)).toEqual([
    ["search_path=public, pg_temp"],
    ["search_path=public, pg_temp"],
  ]);
  await expect(db.query("select public.crm_capture_installer_revision()")).rejects.toThrow(/trigger/i);
  await asRole("anon", () => db.exec("update public.crm_installer_forms set touched = 1"));
  await asRole("anon", () => db.exec("update public.crm_fulfillment_scopes set touched = 1"));
  await asRole("anon", () => db.exec("update public.crm_accountability_tasks set touched = 1"));
  const calls = await db.query<{ fn: string }>("select fn from public.trigger_calls order by fn");
  expect(calls.rows.map((row) => row.fn)).toEqual([
    "crm_capture_installer_revision",
    "crm_fulfillment_scope_event",
    "crm_task_business_event",
  ]);
});

it("can be applied twice without widening the RPC grants", async () => {
  await db.exec(migration);
  const rows = await grants();
  expect(rows.find((row) => row.proname === "crm_create_commission_payment_batch")).toMatchObject({
    anon: false,
    authenticated: false,
    service_role: true,
    public: false,
  });
  expect(rows.find((row) => row.proname === "claim_crm_feedback_request")).toMatchObject({
    anon: false,
    authenticated: false,
    service_role: true,
    public: false,
  });
  expect(rows.filter((row) => row.proname !== "claim_crm_feedback_request" && row.proname !== "crm_create_commission_payment_batch").map((row) => row.proconfig)).toEqual(
    triggerGrantsBefore.map((row) => row.proconfig),
  );
});

it("sets search_path on locked functions that do not have one and leaves a trigger unset", async () => {
  const fresh = new PGlite();
  try {
    await fresh.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table public.crm_feedback_requests (id uuid primary key);
      create function public.crm_create_commission_payment_batch(
        p_recipient text, p_paid_on date, p_period_month date, p_amount numeric,
        p_note text, p_created_by_email text, p_meta jsonb, p_allocations jsonb
      ) returns uuid language plpgsql security definer as $$
      begin
        return '00000000-0000-4000-8000-000000000001'::uuid;
      end $$;
      create function public.claim_crm_feedback_request(
        p_request_id uuid, p_revision integer, p_claimed_by text, p_company_scope text
      ) returns setof public.crm_feedback_requests language plpgsql security definer as $$
      begin
        return;
      end $$;
      create function public.crm_task_business_event()
      returns trigger language plpgsql security definer as $$
      begin
        return new;
      end $$;
      grant execute on function ${commission} to public, anon, authenticated;
      grant execute on function ${claim} to public, anon, authenticated;
      grant execute on function public.crm_task_business_event() to public, anon, authenticated, service_role;
    `);
    await fresh.exec(migration);
    const rows = await fresh.query<GrantRow>(`
      select p.proname,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             exists (
               select 1 from aclexplode(p.proacl) as acl
               where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
             ) as public,
             p.proconfig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in (
          'crm_create_commission_payment_batch',
          'claim_crm_feedback_request',
          'crm_task_business_event'
        )
      order by p.proname
    `);
    expect(rows.rows.find((row) => row.proname === "claim_crm_feedback_request")).toMatchObject({
      anon: false,
      authenticated: false,
      service_role: true,
      public: false,
      proconfig: ["search_path=public"],
    });
    expect(rows.rows.find((row) => row.proname === "crm_create_commission_payment_batch")).toMatchObject({
      anon: false,
      authenticated: false,
      service_role: true,
      public: false,
      proconfig: ["search_path=public"],
    });
    expect(rows.rows.find((row) => row.proname === "crm_task_business_event")).toMatchObject({
      anon: true,
      authenticated: true,
      service_role: true,
      public: true,
      proconfig: null,
    });
  } finally {
    await fresh.close();
  }
});
