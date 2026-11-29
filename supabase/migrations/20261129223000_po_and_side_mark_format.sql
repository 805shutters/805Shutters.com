-- PO numbers and side marks for quotes created after this migration.
-- Replaces quote_side_mark. Adds quote_po_number and quote_customer_name_parts.
-- Does not update, delete, or backfill existing quote or order rows.
-- Keep the name rules aligned with src/lib/crm/po-side-mark.ts.
-- Separator between the last name and the job number is one space.

comment on column public.crm_quotes.side_mark is
  'Automatic side mark for a new quote: Last, First, or the company name. Older rows keep their stored text. A typed side mark is not replaced.';

comment on column public.sales_quotes.side_mark is
  'Automatic side mark for a new quote: Last, First, or the company name. Older rows keep their stored text. A typed side mark is not replaced.';

create or replace function public.quote_customer_name_parts(p_name text)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  cleaned text;
  letters text;
  uniform boolean;
  tokens text[] := array[]::text[];
  token text;
  bare text;
  index integer := 0;
  rebuilt text[] := array[]::text[];
  suffixes text[] := array['jr','sr','ii','iii','iv','v','vi','esq','esquire','junior','senior','2nd','3rd','4th'];
  particles text[] := array['de','da','del','della','di','van','von','der','den','la','le','st','ste','ten','ter','du','dos','das','bin','ibn','al','el'];
  companies text[] := array['llc','inc','incorporated','corp','corporation','co','company','ltd','limited','llp','pllc','pc','trust','associates','holdings','group','enterprises','services','solutions'];
  short_co text[] := array['llc','inc','co','ltd','llp','pc','pllc'];
  comma_at integer := 0;
  left_tokens text[] := array[]::text[];
  right_tokens text[] := array[]::text[];
  head text;
  piece text;
  surname text[] := array[]::text[];
  given text[] := array[]::text[];
  company boolean := false;
  last_name text;
  first_name text;
begin
  cleaned := regexp_replace(btrim(coalesce(p_name, '')), '[[:cntrl:]]', ' ', 'g');
  cleaned := btrim(regexp_replace(cleaned, '\s+', ' ', 'g'));
  if cleaned = '' then
    return jsonb_build_object('kind', 'empty', 'label', '', 'last', '', 'first', '');
  end if;

  letters := regexp_replace(cleaned, '[^A-Za-z]', '', 'g');
  uniform := letters <> '' and (letters = upper(letters) or letters = lower(letters));
  foreach token in array regexp_split_to_array(cleaned, ' ') loop
    index := index + 1;
    if uniform then
      token := initcap(token);
      bare := regexp_replace(lower(token), '[^a-z0-9]', '', 'g');
      if bare = any (short_co) then
        token := upper(regexp_replace(token, '[^A-Za-z0-9]+', '', 'g'));
        if bare = 'pllc' then token := 'PLLC'; end if;
      elsif index > 1 and bare = any (particles) then
        token := lower(token);
      end if;
    end if;
    rebuilt := rebuilt || token;
  end loop;
  tokens := rebuilt;

  foreach token in array tokens loop
    bare := regexp_replace(lower(token), '[^a-z0-9]', '', 'g');
    if bare = any (companies) or position('&' in token) > 0 then
      company := true;
    end if;
  end loop;
  if company then
    return jsonb_build_object(
      'kind', 'business',
      'label', array_to_string(tokens, ' '),
      'last', '',
      'first', ''
    );
  end if;

  for index in 1..coalesce(array_length(tokens, 1), 0) loop
    if position(',' in tokens[index]) > 0 then
      comma_at := index;
      exit;
    end if;
  end loop;

  if comma_at > 0 then
    head := btrim(split_part(tokens[comma_at], ',', 1));
    if comma_at > 1 then
      left_tokens := tokens[1:comma_at - 1];
    end if;
    if head <> '' then
      left_tokens := left_tokens || head;
    end if;
    piece := btrim(split_part(tokens[comma_at], ',', 2));
    if piece <> '' then
      right_tokens := right_tokens || piece;
    end if;
    if comma_at < coalesce(array_length(tokens, 1), 0) then
      right_tokens := right_tokens || tokens[comma_at + 1:array_length(tokens, 1)];
    end if;

    while coalesce(array_length(right_tokens, 1), 0) > 0
      and regexp_replace(lower(right_tokens[array_length(right_tokens, 1)]), '[^a-z0-9]', '', 'g') = any (suffixes)
    loop
      right_tokens := right_tokens[1:array_length(right_tokens, 1) - 1];
    end loop;
    while coalesce(array_length(left_tokens, 1), 0) > 1
      and regexp_replace(lower(left_tokens[array_length(left_tokens, 1)]), '[^a-z0-9]', '', 'g') = any (suffixes)
    loop
      left_tokens := left_tokens[1:array_length(left_tokens, 1) - 1];
    end loop;

    if coalesce(array_length(right_tokens, 1), 0) = 0 then
      tokens := left_tokens;
    else
      last_name := array_to_string(left_tokens, ' ');
      first_name := array_to_string(right_tokens, ' ');
      if last_name !~ '[A-Za-z]' or last_name ~ '^[A-Za-z]\.?$' then
        return jsonb_build_object('kind', 'empty', 'label', '', 'last', '', 'first', '');
      end if;
      return jsonb_build_object('kind', 'person', 'label', last_name, 'last', last_name, 'first', first_name);
    end if;
  end if;

  while coalesce(array_length(tokens, 1), 0) > 1
    and regexp_replace(lower(tokens[array_length(tokens, 1)]), '[^a-z0-9]', '', 'g') = any (suffixes)
  loop
    tokens := tokens[1:array_length(tokens, 1) - 1];
  end loop;
  if coalesce(array_length(tokens, 1), 0) = 0 then
    return jsonb_build_object('kind', 'empty', 'label', '', 'last', '', 'first', '');
  end if;
  if array_length(tokens, 1) = 1 then
    if tokens[1] !~ '[A-Za-z]' or tokens[1] ~ '^[A-Za-z]\.?$' then
      return jsonb_build_object('kind', 'empty', 'label', '', 'last', '', 'first', '');
    end if;
    return jsonb_build_object('kind', 'person', 'label', tokens[1], 'last', tokens[1], 'first', '');
  end if;

  surname := array[tokens[array_length(tokens, 1)]];
  index := array_length(tokens, 1) - 1;
  while index >= 2 loop
    bare := regexp_replace(lower(tokens[index]), '[^a-z0-9]', '', 'g');
    exit when not (bare = any (particles));
    surname := array[tokens[index]] || surname;
    index := index - 1;
  end loop;
  given := tokens[1:array_length(tokens, 1) - coalesce(array_length(surname, 1), 0)];
  last_name := array_to_string(surname, ' ');
  first_name := array_to_string(given, ' ');
  if last_name !~ '[A-Za-z]' or last_name ~ '^[A-Za-z]\.?$' then
    return jsonb_build_object('kind', 'empty', 'label', '', 'last', '', 'first', '');
  end if;
  return jsonb_build_object('kind', 'person', 'label', last_name, 'last', last_name, 'first', coalesce(first_name, ''));
end;
$$;

create or replace function public.quote_side_mark(p_customer_name text, p_quote_number text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  parts jsonb := public.quote_customer_name_parts(p_customer_name);
  mark text;
begin
  if nullif(btrim(coalesce(p_quote_number, '')), '') is null then
    return null;
  end if;
  if parts->>'kind' = 'business' then
    mark := parts->>'label';
  elsif parts->>'kind' = 'person' and coalesce(parts->>'first', '') = '' then
    mark := parts->>'last';
  elsif parts->>'kind' = 'person' then
    mark := (parts->>'last') || ', ' || (parts->>'first');
  else
    return null;
  end if;
  if mark is null or btrim(mark) = '' then
    return null;
  end if;
  return left(mark, 200);
end;
$$;

create or replace function public.quote_po_number(p_customer_name text, p_quote_number text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  parts jsonb := public.quote_customer_name_parts(p_customer_name);
  job text := upper(regexp_replace(btrim(coalesce(p_quote_number, '')), '\s+', '', 'g'));
  prefix text;
  full_po text;
  room integer;
begin
  if job = '' then
    return null;
  end if;
  if parts->>'kind' = 'business' then
    prefix := parts->>'label';
  elsif parts->>'kind' = 'person' then
    prefix := parts->>'last';
  else
    prefix := '';
  end if;
  if coalesce(prefix, '') = '' then
    return left(job, 200);
  end if;
  full_po := prefix || ' ' || job;
  if length(full_po) <= 200 then
    return full_po;
  end if;
  room := 200 - 1 - length(job);
  if room < 1 then
    return left(job, 200);
  end if;
  return rtrim(left(prefix, room)) || ' ' || job;
end;
$$;

revoke all on function public.quote_customer_name_parts(text) from public, anon, authenticated;
revoke all on function public.quote_side_mark(text, text) from public, anon, authenticated;
revoke all on function public.quote_po_number(text, text) from public, anon, authenticated;
grant execute on function public.quote_customer_name_parts(text) to service_role;
grant execute on function public.quote_side_mark(text, text) to service_role;
grant execute on function public.quote_po_number(text, text) to service_role;
