-- Stop new concierge outbox rows.
-- Drops only the calendar insert trigger. The outbox table, its rows,
-- functions, index, and RLS policy stay.

DROP TRIGGER IF EXISTS crm_calendar_events_concierge_enqueue ON public.crm_calendar_events;
