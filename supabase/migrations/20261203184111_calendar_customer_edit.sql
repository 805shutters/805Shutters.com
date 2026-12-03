-- Staff contact corrections are one transaction. Never reschedule, rewrite a
-- signed quote, or issue an appointment-confirmation message for a contact edit.
create function public.crm_edit_calendar_customer(
 p_previous jsonb, p_fields jsonb, p_changes text[], p_normalized_name text,
 p_actor_id uuid, p_actor_email text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 e public.crm_calendar_events; j public.crm_jobs; c public.crm_customers;
 legacy public.sales_805_appointments; snapshot jsonb; event_meta jsonb;
 before_days jsonb; affected record; after_signature jsonb;
 is_return boolean; field text; new_name text := btrim(p_fields->>'name');
begin
 if p_actor_id is null or coalesce(p_actor_email,'') !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
  raise exception 'CUSTOMER_ACTOR: authenticated staff required';
 end if;
 foreach field in array array['name','phone','email','address','city','notes'] loop
  if jsonb_typeof(p_fields->field) is distinct from 'string' then raise exception 'CUSTOMER_FIELDS: invalid field'; end if;
 end loop;
 if coalesce(new_name,'')='' or coalesce(p_normalized_name,'')='' then raise exception 'CUSTOMER_FIELDS: name required'; end if;
 -- Match the scheduling lock order used by booking_admin_reschedule.
 perform 1 from public.booking_schedule_state where id for update;
 select * into e from public.crm_calendar_events where id=(p_previous->'event'->>'id')::uuid for update;
 if not found or to_jsonb(e) is distinct from p_previous->'event' then raise exception 'CUSTOMER_STALE: appointment changed'; end if;
 if e.event_type='block' then raise exception 'CUSTOMER_FIELDS: blocks have no customer'; end if;
 if e.job_id is not null then
  select * into j from public.crm_jobs where id=e.job_id for update;
  if not found or to_jsonb(j) is distinct from p_previous->'job' then raise exception 'CUSTOMER_STALE: job changed'; end if;
  select * into c from public.crm_customers where normalized_name=btrim(regexp_replace(lower(btrim(j.customer_name)),'[^a-z0-9]+',' ','g')) for update;
  if (case when c.id is null then 'null'::jsonb else to_jsonb(c) end) is distinct from p_previous->'customer' then raise exception 'CUSTOMER_STALE: customer changed'; end if;
 end if;
 if e.meta->>'sales_805_appointment_id' is not null then
  select * into legacy from public.sales_805_appointments where id::text=e.meta->>'sales_805_appointment_id' for update;
  if not found or to_jsonb(legacy) is distinct from p_previous->'legacy' then raise exception 'CUSTOMER_STALE: source appointment changed'; end if;
 end if;
 select coalesce(jsonb_object_agg(p.event_id::text,booking_private.admin_day_signature((b.start_at at time zone 'America/Los_Angeles')::date)),'{}'::jsonb)
 into before_days from public.booking_route_protections p join public.booking_commitments b on b.id=p.event_id::text;

 is_return := coalesce(e.meta->>'returnVisit','false')='true';
 snapshot := coalesce(e.meta->'appointmentCustomer','{}'::jsonb)||p_fields;
 event_meta := coalesce(e.meta,'{}'::jsonb)||jsonb_build_object(
  'appointmentCustomer',snapshot,'customer_name',new_name,'customer_phone',p_fields->>'phone',
  'customer_email',p_fields->>'email','customer_address',p_fields->>'address','customer_city',p_fields->>'city');
 if legacy.id is not null then
  update public.sales_805_appointments set customer_name=new_name,customer_phone=nullif(p_fields->>'phone',''),
   customer_phone_normalized=nullif(regexp_replace(p_fields->>'phone','[^0-9]','','g'),''),
   customer_address=p_fields->>'address',notes=nullif(p_fields->>'notes',''),
   metadata=coalesce(metadata,'{}'::jsonb)||event_meta,updated_at=now() where id=legacy.id;
 end if;
 update public.crm_calendar_events set
  title=case when event_type='sales_consult' then new_name||' consultation' else title end,
  location=nullif(p_fields->>'address',''),notes=nullif(p_fields->>'notes',''),meta=event_meta,
  -- A legacy mirror may normalize these; a contact edit preserves the visit.
  start_at=e.start_at,end_at=e.end_at,status=e.status,assigned_to=e.assigned_to,event_type=e.event_type,
  updated_at=now() where id=e.id returning * into e;
 -- Return visits deliberately keep their separate project/customer snapshot.
 if j.id is not null and not is_return then
  update public.crm_jobs set customer_name=case when 'name'=any(p_changes) then new_name else customer_name end,
   phone=case when 'phone'=any(p_changes) then p_fields->>'phone' else phone end,
   email=case when 'email'=any(p_changes) then nullif(p_fields->>'email','') else email end,
   address=case when 'address'=any(p_changes) then nullif(p_fields->>'address','') else address end,
   city=case when 'city'=any(p_changes) then nullif(p_fields->>'city','') else city end,
   notes=case when 'notes'=any(p_changes) then nullif(p_fields->>'notes','') else notes end,updated_at=now()
  where id=j.id;
  if c.id is not null then
   update public.crm_customers set display_name=case when 'name'=any(p_changes) then new_name else display_name end,
    normalized_name=case when 'name'=any(p_changes) then p_normalized_name else normalized_name end,
    phone=case when 'phone'=any(p_changes) then nullif(p_fields->>'phone','') else phone end,
    email=case when 'email'=any(p_changes) then nullif(p_fields->>'email','') else email end,
    address=case when 'address'=any(p_changes) then nullif(p_fields->>'address','') else address end,
    city=case when 'city'=any(p_changes) then nullif(p_fields->>'city','') else city end,updated_at=now() where id=c.id;
  end if;
 end if;
 -- An address correction changes travel signatures. Give only the resulting
 -- staff-edited itinerary the same scoped exception as manual rescheduling.
 for affected in select p.event_id,b.start_at from public.booking_route_protections p
  join public.booking_commitments b on b.id=p.event_id::text loop
  after_signature:=booking_private.admin_day_signature((affected.start_at at time zone 'America/Los_Angeles')::date);
  if before_days->affected.event_id::text is distinct from after_signature then
   insert into public.booking_admin_schedule_overrides(event_id,schedule_signature,rescheduled_event_id,actor_user_id,actor_email)
   values(affected.event_id,after_signature,e.id,p_actor_id,lower(btrim(p_actor_email)))
   on conflict(event_id) do update set schedule_signature=excluded.schedule_signature,
    rescheduled_event_id=excluded.rescheduled_event_id,actor_user_id=excluded.actor_user_id,actor_email=excluded.actor_email,created_at=now();
  end if;
 end loop;
 perform booking_private.validate_protections();
 insert into public.crm_activity_events(actor_auth_user_id,actor_email,entity_type,entity_id,action,before_data,after_data,metadata)
 values(p_actor_id,lower(btrim(p_actor_email)),'calendar_event',e.id,'customer_information_updated',p_previous->'event',to_jsonb(e),
  jsonb_build_object('job_id',e.job_id,'customer_id',c.id,'returnVisit',is_return,'changedFields',to_jsonb(p_changes)));
 return jsonb_build_object('event',to_jsonb(e));
end $$;
revoke all on function public.crm_edit_calendar_customer(jsonb,jsonb,text[],text,uuid,text) from public,anon,authenticated;
grant execute on function public.crm_edit_calendar_customer(jsonb,jsonb,text[],text,uuid,text) to service_role;
