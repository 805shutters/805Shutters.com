-- INSTALL_INVOICE and PAYMENT on the email intake log.
-- Additive. Not applied to production by this pull request.
-- Sorts after 20261129010000_crm_email_intake.sql.

alter table public.crm_email_intake_events
  drop constraint if exists crm_email_intake_events_type_check;

alter table public.crm_email_intake_events
  add constraint crm_email_intake_events_type_check
  check (
    event_type in (
      'ORDER_CONFIRMED',
      'COST',
      'SHIPPED',
      'DELIVERED',
      'BACKORDER',
      'CONTRACT_COPY',
      'MEASURE_DOC',
      'CUSTOMER_EMAIL',
      'INSTALL_INVOICE',
      'PAYMENT'
    )
  );
