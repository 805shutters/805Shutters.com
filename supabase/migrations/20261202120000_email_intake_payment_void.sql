-- Allow PAYMENT_VOID on the email intake log.
-- CRM Writer uses it to zero a payment recorded without bank evidence.
-- The payment row is updated by the intake handler. This file does not
-- change payment rows, drop tables, or drop columns.
-- Not applied to production by the pull request that adds this file.
-- Sorts after 20261129020000_email_intake_invoice_payment.sql.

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
      'PAYMENT',
      'PAYMENT_VOID'
    )
  );
