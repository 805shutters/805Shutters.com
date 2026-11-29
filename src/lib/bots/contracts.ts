import { z } from "zod";
import { isLegacyQuoteId, isNewFormatQuoteId, normalizeQuoteId } from "@/lib/crm/quote-id";

/** Proposed bot bus v1. These contracts do not grant access or execute work. */
export const StageSchema = z.enum(["quote", "sold", "deposit", "ordered", "shipped", "installed", "balance_paid"]);
export type Stage = z.infer<typeof StageSchema>;
export const BotSchema = z.enum(["concierge", "fetch", "crm_writer", "quote_builder", "cfo", "staff_alerts"]);
export const SpecialistSchema = z.enum(["quote_builder", "crm_writer", "cfo"]);
const ActorSchema = z.enum([...BotSchema.options, "quoter", "crm", "staff", "email_intake", "installer"]);
const Id = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1).max(2000);
const Instant = z.iso.datetime({ offset: true });
const Cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const PositiveCents = Cents.refine(value => value > 0, "Must be greater than zero");
const Money = z.strictObject({ amount_cents: Cents, currency: z.literal("USD") });
const AmountDue = z.strictObject({ amount_cents: PositiveCents, currency: z.literal("USD") });

export const JobKeySchema = z.strictObject({
  job_number: z.string().max(80).refine(value =>
    value === normalizeQuoteId(value) && (isNewFormatQuoteId(value) || isLegacyQuoteId(value)),
  "Use the exact canonical 805 job/quote number"),
  side_mark: z.string().trim().min(1).max(200),
});
export type JobKey = z.infer<typeof JobKeySchema>;

export const STAGE_SPECIALIST = {
  quote: "quote_builder", sold: "cfo", deposit: "cfo", ordered: "crm_writer",
  shipped: "crm_writer", installed: "cfo", balance_paid: "cfo",
} as const satisfies Record<Stage, z.infer<typeof SpecialistSchema>>;

export const TransitionSchema = z.discriminatedUnion("from", [
  z.strictObject({ from: z.literal("quote"), to: z.literal("sold") }),
  z.strictObject({ from: z.literal("sold"), to: z.literal("deposit") }),
  z.strictObject({ from: z.literal("deposit"), to: z.literal("ordered") }),
  z.strictObject({ from: z.literal("ordered"), to: z.literal("shipped") }),
  z.strictObject({ from: z.literal("shipped"), to: z.literal("installed") }),
  z.strictObject({ from: z.literal("installed"), to: z.literal("balance_paid") }),
]);

const Evidence = z.strictObject({ record_id: Id, observed_at: Instant });
const Failure = z.strictObject({
  status: z.literal("error"), code: z.enum(["unavailable", "invalid", "conflict", "unsupported", "read_back_failed"]),
  detail: Text,
});
const Fields = z.array(z.enum(["job", "stage", "quote", "payments"])).min(1).max(4)
  .refine(fields => new Set(fields).size === fields.length, "Duplicate fields");

export const FetchRecordSchema = z.strictObject({
  job: z.strictObject({
    record_id: Id,
    orders: z.array(z.strictObject({ record_id: Id, manufacturer_order_ref: Id, ordered_at: Instant })).optional(),
    costs: z.array(z.strictObject({ record_id: Id, cost: Money })).optional(),
    shipments: z.array(z.strictObject({ record_id: Id, shipment_ref: Id, shipped_at: Instant })).optional(),
    installation: z.strictObject({ record_id: Id, installed_at: Instant }).nullable().optional(),
    payment_links: z.array(z.strictObject({ record_id: Id, request_id: Id, crm_link_record_id: Id })).optional(),
  }).optional(),
  stage: z.strictObject({ name: StageSchema, entered_at: Instant }).optional(),
  quote: z.strictObject({ record_id: Id, status: z.enum(["draft", "sent", "sold"]) }).nullable().optional(),
  payments: z.strictObject({
    ledger_record_id: Id, as_of: Instant, amount_due: Money,
    deposit_received: z.boolean(), balance_paid: z.boolean(),
    receipts: z.array(z.strictObject({ record_id: Id, ledger_record_id: Id, payment: AmountDue, received_at: Instant })).optional(),
  }).refine(value => !value.balance_paid || value.amount_due.amount_cents === 0,
    "A paid balance cannot have an amount due").optional(),
}).refine(record => Object.keys(record).length > 0, "Empty records are not successful reads");

export const WriteOperationSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("order"), manufacturer_order_ref: Id, ordered_at: Instant, evidence: Evidence }),
  z.strictObject({ operation: z.literal("cost"), cost: Money, evidence: Evidence }),
  z.strictObject({ operation: z.literal("shipping"), shipment_ref: Id, shipped_at: Instant, evidence: Evidence }),
  z.strictObject({ operation: z.literal("install"), installed_at: Instant, evidence: Evidence }),
  // Recording an externally confirmed payment is not initiating a charge or transfer.
  z.strictObject({ operation: z.literal("payment"), ledger_record_id: Id, payment: AmountDue, received_at: Instant, evidence: Evidence }),
  z.strictObject({ operation: z.literal("stage"), transition: TransitionSchema, evidence: Evidence }),
  z.strictObject({ operation: z.literal("payment_link"), request_id: Id, crm_link_record_id: Id, evidence: Evidence }),
]);

export const StaffAlertEventSchema = z.discriminatedUnion("event_type", [
  z.strictObject({
    event_type: z.literal("specialist_empty"), stage: StageSchema, question: Text,
    specialist: SpecialistSchema, reason: z.enum(["empty", "error", "timeout"]), question_id: Id,
  }),
  z.strictObject({ event_type: z.literal("balance_unpaid"), stage: z.literal("installed"), balance_open_id: Id, checked_at: Instant }),
  z.strictObject({
    event_type: z.literal("stage_gap"), stage: z.enum(["quote", "sold", "deposit", "ordered", "shipped"]),
    entered_at: Instant, checked_at: Instant, limit_hours: z.number().positive().finite(),
  }).refine(value => Date.parse(value.checked_at) - Date.parse(value.entered_at) >= value.limit_hours * 3_600_000,
    "Stage has not reached its configured time limit"),
  z.strictObject({ event_type: z.literal("financial_mismatch"), stage: StageSchema, ledger_record_id: Id, reason: z.enum(["identity", "amount", "currency", "stale", "duplicate"]) }),
]);

const envelope = {
  version: z.literal(1), company: z.literal("805_shutters"), message_id: Id, correlation_id: Id,
  causation_id: Id, idempotency_key: Id, occurred_at: Instant, job: JobKeySchema,
  sender: ActorSchema, recipient: ActorSchema,
};
function message<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({ ...envelope, type: z.literal(type), payload });
}

export const HOUR_MS = 3_600_000;
export const BALANCE_WAIT_MS = 24 * HOUR_MS;
const BalanceOpenPayload = z.strictObject({
  installed_at: Instant, checked_at: Instant, amount_due: AmountDue, ledger_record_id: Id,
}).refine(value => Date.parse(value.checked_at) - Date.parse(value.installed_at) >= BALANCE_WAIT_MS,
  "BALANCE OPEN requires an installed job and a payment check at least 24 hours later");

const MessageUnion = z.discriminatedUnion("type", [
  message("specialist_question", z.strictObject({ stage: StageSchema, question: Text, deadline_at: Instant })),
  message("specialist_result", z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("answered"), answer: Text, evidence: Evidence }),
    z.strictObject({ status: z.literal("empty") }),
    z.strictObject({ status: z.literal("error"), detail: Text }),
    z.strictObject({ status: z.literal("timeout") }),
  ])),
  message("fetch_request", z.strictObject({ fields: Fields })),
  message("fetch_result", z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("found"), record: FetchRecordSchema, read_at: Instant }),
    z.strictObject({ status: z.literal("not_found") }), Failure,
  ])),
  message("write_request", WriteOperationSchema),
  message("write_result", z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("recorded"), record_id: Id, read_back: z.strictObject({ record_id: Id, checked_at: Instant }) })
      .refine(value => value.record_id === value.read_back.record_id, "Read-back must identify the written record"),
    Failure,
  ])),
  message("quote_draft_request", z.strictObject({
    priced_lines: z.array(z.strictObject({
      line_id: Id, description: Text, quantity: z.number().int().positive().max(10000),
      unit_price: Money, pricing_source: Id,
    })).min(1).max(500).refine(lines => new Set(lines.map(line => line.line_id)).size === lines.length,
      "Duplicate priced line IDs"),
  })),
  message("quote_draft_result", z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("draft"), draft_quote_id: Id }), Failure,
  ])),
  // Normalized ledger event, not the existing SQL webhook wire payload.
  message("ledger_event", z.strictObject({
    event: z.enum(["sold", "deposit_recorded", "balance_recorded", "adjustment"]),
    ledger_record_id: Id, recorded_at: Instant, amount_due: Money,
  })),
  message("balance_open", BalanceOpenPayload),
  message("payment_link_request", z.strictObject({
    purpose: z.enum(["deposit", "balance"]), quote_id: Id,
    expected_amount_due: AmountDue, ledger_record_id: Id,
  })),
  message("payment_link_result", z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("created"), crm_link_record_id: Id, amount: AmountDue }),
    Failure,
  ])),
  message("stage_handoff", z.strictObject({ transition: TransitionSchema, evidence: Evidence })),
  message("staff_alert", StaffAlertEventSchema),
  message("staff_delivery", z.strictObject({
    alert_id: Id,
    recipients: z.strictObject({
      mike: z.enum(["held", "accepted", "delivered", "failed", "unknown", "deduped"]),
      jessica: z.enum(["held", "accepted", "delivered", "failed", "unknown", "deduped"]),
    }),
    checked_at: Instant,
  })),
]);

type RawMessage = z.infer<typeof MessageUnion>;
const readers = ["concierge", "crm_writer", "quote_builder", "cfo", "staff_alerts", "quoter", "email_intake"];
const specialists = SpecialistSchema.options;
function writerRequestAllowed(m: Extract<RawMessage, { type: "write_request" }>): boolean {
  if (m.recipient !== "crm_writer") return false;
  const op = m.payload;
  switch (m.sender) {
    case "staff": return true;
    case "email_intake": return ["order", "cost", "shipping"].includes(op.operation);
    case "installer": return op.operation === "install";
    case "cfo": return op.operation === "payment" || op.operation === "payment_link"
      || (op.operation === "stage" && ["deposit", "balance_paid"].includes(op.transition.to));
    case "crm": return op.operation === "stage" && op.transition.to === "sold";
    default: return false;
  }
}
function routeAllowed(m: RawMessage): boolean {
  switch (m.type) {
    case "specialist_question": return m.sender === "concierge" && m.recipient === STAGE_SPECIALIST[m.payload.stage];
    case "specialist_result": return (specialists as readonly string[]).includes(m.sender) && m.recipient === "concierge";
    case "fetch_request": return readers.includes(m.sender) && m.recipient === "fetch";
    case "fetch_result": return m.sender === "fetch" && readers.includes(m.recipient);
    case "write_request": return writerRequestAllowed(m);
    case "write_result": return m.sender === "crm_writer" && ["cfo", "email_intake", "staff", "installer", "crm"].includes(m.recipient);
    case "quote_draft_request": return m.sender === "quoter" && m.recipient === "quote_builder";
    case "quote_draft_result": return m.sender === "quote_builder" && m.recipient === "quoter";
    case "ledger_event": return m.sender === "crm" && m.recipient === "cfo";
    case "balance_open": return m.sender === "concierge" && m.recipient === "cfo";
    case "payment_link_request": return m.sender === "cfo" && m.recipient === "crm";
    case "payment_link_result": return m.sender === "crm" && m.recipient === "cfo";
    case "stage_handoff": return m.sender === "crm_writer" && m.recipient === "concierge";
    case "staff_alert": return m.recipient === "staff_alerts" && m.sender === (m.payload.event_type === "financial_mismatch" ? "cfo" : "concierge");
    case "staff_delivery": return m.sender === "staff_alerts" && ["concierge", "cfo"].includes(m.recipient);
  }
}

export const BotMessageSchema = MessageUnion.superRefine((m, context) => {
  if (!routeAllowed(m)) context.addIssue({ code: "custom", path: ["recipient"], message: "Message is outside this actor's responsibility" });
  if (m.type === "staff_alert" && m.payload.event_type === "specialist_empty"
    && m.payload.specialist !== STAGE_SPECIALIST[m.payload.stage]) {
    context.addIssue({ code: "custom", path: ["payload", "specialist"], message: "Failed specialist must match the stage route" });
  }
  if (m.type === "specialist_question" && Date.parse(m.payload.deadline_at) <= Date.parse(m.occurred_at)) {
    context.addIssue({ code: "custom", path: ["payload", "deadline_at"], message: "Deadline must follow the question" });
  }
});
export type BotMessage = z.infer<typeof BotMessageSchema>;
export type MessageOf<T extends BotMessage["type"]> = Extract<BotMessage, { type: T }>;

/** Validate the reply against the stored request, not just a self-asserted envelope. */
export function replyMatches(request: BotMessage, reply: BotMessage): boolean {
  if (!BotMessageSchema.safeParse(request).success || !BotMessageSchema.safeParse(reply).success) return false;
  const replies: Partial<Record<BotMessage["type"], BotMessage["type"]>> = {
    specialist_question: "specialist_result", fetch_request: "fetch_result", write_request: "write_result",
    quote_draft_request: "quote_draft_result", payment_link_request: "payment_link_result", staff_alert: "staff_delivery",
  };
  if (replies[request.type] !== reply.type || reply.causation_id !== request.message_id
    || reply.correlation_id !== request.correlation_id || reply.sender !== request.recipient
    || reply.recipient !== request.sender || reply.job.job_number !== request.job.job_number
    || reply.job.side_mark !== request.job.side_mark
    || Date.parse(reply.occurred_at) < Date.parse(request.occurred_at)) return false;
  if (request.type === "fetch_request" && reply.type === "fetch_result" && reply.payload.status === "found") {
    const returned = Object.keys(reply.payload.record);
    return returned.length === request.payload.fields.length && request.payload.fields.every(field => returned.includes(field));
  }
  return true;
}

export const BalanceFollowUpSchema = z.strictObject({
  stage: StageSchema, installed_at: Instant, checked_at: Instant, amount_due: Money,
  balance_open_at: Instant.nullable(), staff_alerted: z.boolean(),
}).superRefine((state, context) => {
  const installed = Date.parse(state.installed_at);
  const checked = Date.parse(state.checked_at);
  const opened = state.balance_open_at === null ? null : Date.parse(state.balance_open_at);
  if (checked < installed || (opened !== null && (opened < installed + BALANCE_WAIT_MS || opened > checked))
    || (state.staff_alerted && opened === null)) {
    context.addIssue({ code: "custom", message: "Invalid balance follow-up timeline" });
  }
});

/** Pure decision only; the dispatcher must atomically persist/claim each action once. */
export function nextBalanceAction(input: z.infer<typeof BalanceFollowUpSchema>): "none" | "balance_open" | "staff_alert" {
  const state = BalanceFollowUpSchema.parse(input);
  if (state.stage !== "installed" || state.amount_due.amount_cents === 0 || state.staff_alerted) return "none";
  if (state.balance_open_at === null) {
    return Date.parse(state.checked_at) - Date.parse(state.installed_at) >= BALANCE_WAIT_MS ? "balance_open" : "none";
  }
  return Date.parse(state.checked_at) - Date.parse(state.balance_open_at) >= BALANCE_WAIT_MS ? "staff_alert" : "none";
}
