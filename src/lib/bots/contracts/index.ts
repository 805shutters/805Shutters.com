/**
 * Typed messages for the 805 bots. Routes do not import this module.
 * Parsing a message does not write a quote, send a text, or move money.
 */
export { canonicalJobNumberSchema, dollarSchema, positiveDollarSchema, uuidSchema } from "./common";
export { fetchRequestSchema, fetchResponseSchema, type FetchRequest, type FetchResponse } from "./fetch";
export {
  cfoLedgerRequestSchema,
  cfoLedgerResponseSchema,
  type CfoLedgerRequest,
  type CfoLedgerResponse,
} from "./cfo";
export {
  staffAlertRequestSchema,
  staffAlertResponseSchema,
  type StaffAlertRequest,
  type StaffAlertResponse,
} from "./staff-alerts";
export {
  CRM_WRITER_OPERATIONAL_TYPES,
  crmWriterInvoiceResponseSchema,
  crmWriterOperationalResponseSchema,
  crmWriterPaymentResponseSchema,
  crmWriterPaymentVoidResponseSchema,
  crmWriterRequestSchema,
  crmWriterResponseSchema,
  crmWriterTypesCoverIntake,
  type CrmWriterInvoiceResponse,
  type CrmWriterOperationalResponse,
  type CrmWriterPaymentResponse,
  type CrmWriterPaymentVoidResponse,
  type CrmWriterRequest,
  type CrmWriterResponse,
} from "./crm-writer";
export {
  quoteBuilderDraftRequestSchema,
  quoteBuilderDraftResponseSchema,
  type QuoteBuilderDraftRequest,
  type QuoteBuilderDraftResponse,
} from "./quote-builder";
export { QUOTE_BUILD_SCHEMA, quoteBuildShippingSchema } from "./shipping";
export {
  SPECIALIST_EMPTY_EVENT_TYPES,
  specialistEmptyEventSchema,
  type SpecialistEmptyEvent,
} from "./events";

/** Export names the architecture doc must mention. */
export const CONTRACT_SCHEMA_NAMES = [
  "quoteBuildShippingSchema",
  "fetchRequestSchema",
  "fetchResponseSchema",
  "crmWriterRequestSchema",
  "crmWriterOperationalResponseSchema",
  "crmWriterPaymentResponseSchema",
  "crmWriterPaymentVoidResponseSchema",
  "crmWriterInvoiceResponseSchema",
  "crmWriterResponseSchema",
  "quoteBuilderDraftRequestSchema",
  "quoteBuilderDraftResponseSchema",
  "cfoLedgerRequestSchema",
  "cfoLedgerResponseSchema",
  "staffAlertRequestSchema",
  "staffAlertResponseSchema",
  "specialistEmptyEventSchema",
] as const;
