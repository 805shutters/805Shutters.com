-- Preserve contact corrections without recalculating saved quotes.
-- Only name/phone/email qualify. Authorization, locking, revision checks,
-- protected fields and append-only audit events remain unchanged.
do $migration$
declare
  definition text;
  previous text;
begin
  definition := pg_get_functiondef(
    'public.mutate_quote_v2_structure(uuid,bigint,text,uuid,jsonb)'::regprocedure
  );
  previous := definition;
  definition := replace(definition, $old$  v_selected_designs jsonb;$old$, $new$  v_selected_designs jsonb;
  v_preserve_pricing boolean;$new$);
  if definition = previous then
    raise exception 'Contact pricing preservation target 1 changed; refusing partial repair.';
  end if;
  previous := definition;
  definition := replace(definition, $old$  -- Every structural revision invalidates quote-wide pricing because freight,
  -- oversize, processing, and selection eligibility can depend on any line.
  -- Immutable snapshot history remains append-only; only mutable pointers and
  -- customer-visible prices are cleared.
  update public.sales_quote_designs designs
     set unit_price = 0,
         quote_v2_selection = '{}'::jsonb,
         quote_v2_price_status = 'stale',
         quote_v2_selection_fingerprint = null,
         quote_v2_priced_catalog_version = null,
         quote_v2_priced_at = null,
         current_v2_snapshot_id = null,
         options_json = public.quote_v2_structure_sanitize_options(
           coalesce(designs.options_json, '{}'::jsonb)
         )
    from public.sales_quote_active_line_items lines
   where lines.id = designs.line_item_id
     and lines.quote_id = p_quote_id;

  v_new_revision := p_expected_revision + 1;
  update public.sales_quotes
     set quote_v2_status = case when v_line_count = 0 then 'draft' else 'stale' end,
         quote_v2_catalog_version = null,
         quote_v2_revision = v_new_revision,
         quote_v2_last_priced_at = null,
         total_amount = 0,
         product_cost = 0,
         manufacturer_cost = 0,
         profit_amount = 0,
         updated_at = now()
   where id = p_quote_id;
$old$, $new$  -- Contact corrections leave every pricing input unchanged. Mixed batches
  -- and all other edits still invalidate pricing.
  select bool_and(
    operation ->> 'type' = 'quote.update'
    and (coalesce(operation -> 'patch', '{}'::jsonb)
      - array['customerName', 'customerPhone', 'customerEmail']::text[]) = '{}'::jsonb
  ) into v_preserve_pricing
  from jsonb_array_elements(p_operations) operation;

  if v_preserve_pricing then
    v_new_revision := p_expected_revision + 1;
    update public.sales_quotes
       set quote_v2_revision = v_new_revision, updated_at = now()
     where id = p_quote_id;
  else
  -- Every structural revision invalidates quote-wide pricing because freight,
  -- oversize, processing, and selection eligibility can depend on any line.
  -- Immutable snapshot history remains append-only; only mutable pointers and
  -- customer-visible prices are cleared.
  update public.sales_quote_designs designs
     set unit_price = 0,
         quote_v2_selection = '{}'::jsonb,
         quote_v2_price_status = 'stale',
         quote_v2_selection_fingerprint = null,
         quote_v2_priced_catalog_version = null,
         quote_v2_priced_at = null,
         current_v2_snapshot_id = null,
         options_json = public.quote_v2_structure_sanitize_options(
           coalesce(designs.options_json, '{}'::jsonb)
         )
    from public.sales_quote_active_line_items lines
   where lines.id = designs.line_item_id
     and lines.quote_id = p_quote_id;

  v_new_revision := p_expected_revision + 1;
  update public.sales_quotes
     set quote_v2_status = case when v_line_count = 0 then 'draft' else 'stale' end,
         quote_v2_catalog_version = null,
         quote_v2_revision = v_new_revision,
         quote_v2_last_priced_at = null,
         total_amount = 0,
         product_cost = 0,
         manufacturer_cost = 0,
         profit_amount = 0,
         updated_at = now()
   where id = p_quote_id;

  end if;$new$);
  if definition = previous then
    raise exception 'Contact pricing preservation target 2 changed; refusing partial repair.';
  end if;
  previous := definition;
  definition := replace(definition, $old$    'quoteV2Status', case when v_line_count = 0 then 'draft' else 'stale' end,$old$, $new$    'quoteV2Status', case when v_preserve_pricing then v_quote.quote_v2_status
      when v_line_count = 0 then 'draft' else 'stale' end,
    'pricingPreserved', v_preserve_pricing,$new$);
  if definition = previous then
    raise exception 'Contact pricing preservation target 3 changed; refusing partial repair.';
  end if;
  execute definition;
end $migration$;
