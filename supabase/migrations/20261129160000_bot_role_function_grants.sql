-- Function, sequence, and remaining table grants for the three 805 bot roles.
-- Additive. Not applied to production by the pull request that adds this file.
-- Depends on 20261129140000_bot_single_writer_roles.sql.
-- Does not set LOGIN, a password, or BYPASSRLS.
-- Does not grant to public.
-- Does not grant these roles to authenticator, anon, authenticated, service_role, or postgres.
-- Does not drop, delete, or alter a table.
--
-- Call sites (805 only):
--
-- bot_quote_builder, quote-build-v1 / quote front door:
--   create_quote_v2_draft
--     src/lib/crm/quote-front-door-server.ts
--     src/app/api/crm/quote-front-door/draft/route.ts
--     src/app/api/crm/sales-quotes/v2/route.ts
--   mutate_quote_v2_structure
--     src/lib/crm/quote-build-v1.ts writeQuoteBuildShipping
--     src/lib/crm/quote-front-door-batch.ts salesQuoteStructureWriter
--   set_sales_quote_line_price
--     src/lib/crm/quote-build-v1.ts priceQuoteBuildShipping
--   quote_next_required_field, quote_validate_tapped_value
--     src/lib/crm/quote-front-door-server.ts
--   Those two read functions are security invoker. They call the
--   quote_sequence_* helpers listed below, so the role needs execute
--   on the helpers and select on the sequence tables they read.
--   Read tables: crm_customers, quote_category_field_sequence,
--   quote_catalog_field_choice, quote_sequence_field_alias,
--   quote_sequence_catalog_gap.
--
-- bot_crm_writer, POST /api/crm/email-intake/:
--   The handler does not call a payment, shipped-date, or job-status RPC.
--   It updates crm_jobs and writes the tables granted below.
--   src/lib/crm/email-intake.ts
--   src/lib/crm/email-intake/payment.ts
--   src/lib/crm/email-intake/install-invoice.ts
--   src/lib/crm/installation-invoices.ts applyInstallationInvoiceCostOnly
--
-- bot_fetch_readonly, GET /api/crm/fetch/:
--   src/lib/crm/bot-single-writers.ts handleBotFetch
--   Select on the job and quote tables is already granted. This file
--   adds no function, sequence, or table privilege for Fetch.
--
-- Not granted:
--   apply_crm_quote_shipped_date is the shipped-date reader, not email intake.
--   allocate_stripe_payment and reconcile_square_quote_payment move quote
--   status. recordPayment inserts a ledger row and does not call them.
--   prepare_quote_v2_customer_send and the native delivery functions send quotes.
--   allocate_805_quote_id is called inside security-definer create_quote_v2_draft.
--   set_quote_live_margin is not on the quote-build-v1 path.
--   Trigger functions stay as they are. An insert does not need execute
--   on the trigger function.
--
-- crm_create_commission_payment_batch stays executable by service_role.
-- src/lib/crm/backend.ts calls it that way. Execute is removed from
-- public, anon, and authenticated before any of these roles can log in.
-- claim_crm_feedback_request is the other non-trigger security-definer
-- function the go-live note found callable by anon. The feedback route
-- calls it as service_role. The trigger functions crm_task_business_event,
-- crm_capture_installer_revision, and crm_fulfillment_scope_event are not
-- locked here.

do $bot_role_function_grants$
declare
  sig text;
  rel text;
  op text;
  privs text;
  policy text;
  seq record;
  fn record;
  quote_functions text[] := array[
    'public.create_quote_v2_draft(text, uuid, jsonb)',
    'public.mutate_quote_v2_structure(uuid, bigint, text, uuid, jsonb)',
    'public.set_sales_quote_line_price(uuid, uuid, text, numeric, uuid, bigint, uuid, boolean)',
    'public.quote_next_required_field(jsonb, text, text)',
    'public.quote_validate_tapped_value(jsonb, text, text, text, jsonb)',
    'public.quote_sequence_resolve_version(text, text, text)',
    'public.quote_sequence_field_answer(jsonb, text, text, text, text)',
    'public.quote_sequence_applies_state(jsonb, jsonb, text, text, text, integer)',
    'public.quote_sequence_value_blank(jsonb)',
    'public.quote_sequence_answer_conflict(jsonb, text, text, text, text)',
    'public.quote_sequence_typed_valid(text, jsonb, integer)',
    'public.quote_sequence_matching_choices(text, text, text, text, jsonb)',
    'public.quote_sequence_when_matches(jsonb, jsonb)'
  ];
  quote_read_tables text[] := array[
    'crm_customers',
    'quote_category_field_sequence',
    'quote_catalog_field_choice',
    'quote_sequence_field_alias',
    'quote_sequence_catalog_gap'
  ];
  -- Email-intake writes. crm_vendor_order_drafts is select and update only.
  writer_tables text[] := array[
    'crm_email_intake_events',
    'crm_quote_bookkeeping_entries',
    'crm_vendor_order_drafts',
    'crm_order_cogs_emails',
    'crm_activity_events',
    'crm_quote_bookkeeping_payments',
    'crm_installation_invoice_emails'
  ];
  -- Tables each role is allowed to insert into, including the previous migration.
  -- Identity and serial sequences on those tables get usage and select.
  writer_insert_tables text[] := array[
    'crm_jobs',
    'crm_calendar_events',
    'crm_shipping_notices',
    'crm_job_mts_install_links',
    'sales_805_appointments',
    'crm_email_intake_events',
    'crm_quote_bookkeeping_entries',
    'crm_order_cogs_emails',
    'crm_activity_events',
    'crm_quote_bookkeeping_payments',
    'crm_installation_invoice_emails'
  ];
  quote_insert_tables text[] := array[
    'crm_quotes',
    'crm_quote_line_items',
    'crm_quote_designs',
    'sales_quotes',
    'sales_quote_line_items',
    'sales_quote_designs',
    'sales_quote_media',
    'mobile_quote_photos'
  ];
begin
  if not exists (select 1 from pg_roles where rolname = 'bot_crm_writer')
    or not exists (select 1 from pg_roles where rolname = 'bot_quote_builder')
    or not exists (select 1 from pg_roles where rolname = 'bot_fetch_readonly')
  then
    raise exception 'bot roles are missing. Apply 20261129140000_bot_single_writer_roles.sql first.';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'service_role is missing. The commission and feedback locks would remove their caller.';
  end if;

  if to_regprocedure('public.crm_create_commission_payment_batch(text, date, date, numeric, text, text, jsonb, jsonb)') is null then
    raise exception 'crm_create_commission_payment_batch(text, date, date, numeric, text, text, jsonb, jsonb) is not installed.';
  end if;
  if to_regprocedure('public.claim_crm_feedback_request(uuid, integer, text, text)') is null then
    raise exception 'claim_crm_feedback_request(uuid, integer, text, text) is not installed.';
  end if;

  for fn in
    select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as signature
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('crm_create_commission_payment_batch', 'claim_crm_feedback_request')
  loop
    execute format('revoke all on function %s from public', fn.signature);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', fn.signature);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', fn.signature);
    end if;
    execute format('grant execute on function %s to service_role', fn.signature);
  end loop;

  foreach sig in array quote_functions loop
    if to_regprocedure(sig) is null then
      raise exception 'bot_quote_builder function is not installed: %', sig;
    end if;
    execute format('grant execute on function %s to bot_quote_builder', sig);
  end loop;

  grant usage on schema public to bot_crm_writer, bot_quote_builder;

  foreach rel in array quote_read_tables loop
    if to_regclass('public.' || rel) is null then
      continue;
    end if;
    if not exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = rel
        and c.relrowsecurity
    ) then
      raise exception 'bot_quote_builder select refused: public.% has row security off', rel;
    end if;
    execute format('grant select on table public.%I to bot_quote_builder', rel);
    policy := 'bot_quote_builder_read_' || rel;
    if not exists (
      select 1
      from pg_policy p
      join pg_class c on c.oid = p.polrelid
      where c.relname = rel
        and p.polname = policy
    ) then
      execute format(
        'create policy %I on public.%I for select to bot_quote_builder using (true)',
        policy, rel
      );
    end if;
  end loop;

  foreach rel in array writer_tables loop
    if to_regclass('public.' || rel) is null then
      continue;
    end if;
    if not exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = rel
        and c.relrowsecurity
    ) then
      raise exception 'bot_crm_writer grant refused: public.% has row security off', rel;
    end if;
    privs := case rel
      when 'crm_vendor_order_drafts' then 'select, update'
      when 'crm_email_intake_events' then 'select, insert'
      when 'crm_activity_events' then 'select, insert'
      when 'crm_quote_bookkeeping_payments' then 'select, insert'
      else 'select, insert, update'
    end;
    execute format('grant %s on table public.%I to bot_crm_writer', privs, rel);
    foreach op in array string_to_array(replace(privs, ' ', ''), ',') loop
      policy := 'bot_crm_writer_' || op || '_' || rel;
      if exists (
        select 1
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        where c.relname = rel
          and p.polname = policy
      ) then
        continue;
      end if;
      if op = 'select' then
        execute format(
          'create policy %I on public.%I for select to bot_crm_writer using (true)',
          policy, rel
        );
      elsif op = 'insert' then
        execute format(
          'create policy %I on public.%I for insert to bot_crm_writer with check (true)',
          policy, rel
        );
      elsif op = 'update' then
        execute format(
          'create policy %I on public.%I for update to bot_crm_writer using (true) with check (true)',
          policy, rel
        );
      else
        raise exception 'unexpected bot_crm_writer privilege % on %', op, rel;
      end if;
    end loop;
  end loop;

  for seq in
    select n.nspname, s.relname
    from pg_class s
    join pg_namespace n on n.oid = s.relnamespace
    join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
    join pg_class t on t.oid = d.refobjid
    where s.relkind = 'S'
      and t.relnamespace = 'public'::regnamespace
      and t.relname = any (writer_insert_tables)
  loop
    execute format('grant usage, select on sequence %I.%I to bot_crm_writer', seq.nspname, seq.relname);
  end loop;

  for seq in
    select n.nspname, s.relname
    from pg_class s
    join pg_namespace n on n.oid = s.relnamespace
    join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
    join pg_class t on t.oid = d.refobjid
    where s.relkind = 'S'
      and t.relnamespace = 'public'::regnamespace
      and t.relname = any (quote_insert_tables)
  loop
    execute format('grant usage, select on sequence %I.%I to bot_quote_builder', seq.nspname, seq.relname);
  end loop;
end
$bot_role_function_grants$;

comment on role bot_crm_writer is
  '805 CRM Writer. NOLOGIN. Email-intake job updates plus intake, bookkeeping, payment, shipping, vendor-draft, order-cost, installation-invoice, and activity rows. No quote send and no payment RPC.';
comment on role bot_quote_builder is
  '805 Quote Builder. NOLOGIN. Draft quotes through create_quote_v2_draft, mutate_quote_v2_structure, and set_sales_quote_line_price, plus the front-door field reads. No send.';
comment on role bot_fetch_readonly is
  '805 Fetch. NOLOGIN. Select on job and quote tables. No insert, update, delete, or write function.';
