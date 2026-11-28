-- Single-writer roles for the 805 CRM bots. Additive only.
-- Not applied to production by the pull request that adds this file.
--
-- bot_crm_writer       805 CRM Writer. Insert and update on job tables.
-- bot_quote_builder    805 Quote Builder. Insert and update on quote,
--                      quote-line, and quote-item tables.
-- bot_fetch_readonly   805 Fetch. Select on those tables, nothing else.
--
-- The roles are NOLOGIN. This file does not set a password, does not
-- grant LOGIN, and does not grant the roles to authenticator, anon,
-- authenticated, service_role, or postgres. Mike turns a role into a
-- direct connection out of band, for example:
--   alter role bot_crm_writer with login password '<set outside the repo>';
-- A password does not belong in git.
--
-- service_role and postgres are not revoked, altered, or dropped.
-- Existing policies stay. No table is altered, dropped, or rewritten.
-- Grants run only when the table is already present.

do $bot_single_writer_roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'bot_crm_writer') then
    create role bot_crm_writer nologin nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'bot_quote_builder') then
    create role bot_quote_builder nologin nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'bot_fetch_readonly') then
    create role bot_fetch_readonly nologin nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
  end if;
end
$bot_single_writer_roles$;

comment on role bot_crm_writer is
  '805 CRM Writer. NOLOGIN. Direct insert and update on job tables only. Mike sets LOGIN and the password out of band.';
comment on role bot_quote_builder is
  '805 Quote Builder. NOLOGIN. Direct insert and update on quote, line, and item tables only. Mike sets LOGIN and the password out of band.';
comment on role bot_fetch_readonly is
  '805 Fetch. NOLOGIN. Select on job and quote tables. No insert, update, or delete. Mike sets LOGIN and the password out of band.';

grant usage on schema public to bot_crm_writer, bot_quote_builder, bot_fetch_readonly;

do $bot_single_writer_grants$
declare
  job_tables text[] := array[
    'crm_jobs',
    'crm_calendar_events',
    'crm_shipping_notices',
    'crm_job_mts_install_links',
    'sales_805_appointments'
  ];
  quote_tables text[] := array[
    'crm_quotes',
    'crm_quote_line_items',
    'crm_quote_designs',
    'sales_quotes',
    'sales_quote_line_items',
    'sales_quote_designs',
    'sales_quote_media',
    'mobile_quote_photos'
  ];
  rel text;
begin
  foreach rel in array job_tables loop
    if to_regclass('public.' || rel) is null then
      continue;
    end if;
    execute format('grant select, insert, update on table public.%I to bot_crm_writer', rel);
    execute format('grant select on table public.%I to bot_quote_builder, bot_fetch_readonly', rel);
    execute format(
      'create policy %I on public.%I for select to bot_crm_writer using (true)',
      'bot_crm_writer_select_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for insert to bot_crm_writer with check (true)',
      'bot_crm_writer_insert_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for update to bot_crm_writer using (true) with check (true)',
      'bot_crm_writer_update_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for select to bot_quote_builder using (true)',
      'bot_quote_builder_read_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for select to bot_fetch_readonly using (true)',
      'bot_fetch_readonly_' || rel, rel
    );
  end loop;

  foreach rel in array quote_tables loop
    if to_regclass('public.' || rel) is null then
      continue;
    end if;
    execute format('grant select, insert, update on table public.%I to bot_quote_builder', rel);
    execute format('grant select on table public.%I to bot_crm_writer, bot_fetch_readonly', rel);
    execute format(
      'create policy %I on public.%I for select to bot_quote_builder using (true)',
      'bot_quote_builder_select_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for insert to bot_quote_builder with check (true)',
      'bot_quote_builder_insert_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for update to bot_quote_builder using (true) with check (true)',
      'bot_quote_builder_update_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for select to bot_crm_writer using (true)',
      'bot_crm_writer_read_' || rel, rel
    );
    execute format(
      'create policy %I on public.%I for select to bot_fetch_readonly using (true)',
      'bot_fetch_readonly_' || rel, rel
    );
  end loop;
end
$bot_single_writer_grants$;
