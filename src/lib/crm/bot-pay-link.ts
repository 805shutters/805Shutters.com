import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServiceClient } from "@/lib/supabase-server";
import {
  createStripePaymentLink,
  LegacySquareHoldError,
  type StripePaymentLink,
} from "@/lib/crm/stripe-collection";

const MAX_BODY_BYTES = 1024;
const REAL_CALLS_PER_JOB = 3;
const REAL_CALLS_PER_BOT = 20;
const DRY_RUNS_PER_BOT = 20;
const JOB_NUMBER = /^805-(\d{1,6})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_KEYS = new Set(["job_number", "requested_by", "request_id", "dry_run"]);

type PayError =
  | "flag_off"
  | "bad_key"
  | "bad_request"
  | "not_found"
  | "ambiguous"
  | "not_a_contract"
  | "no_balance"
  | "already_paid"
  | "legacy_square_hold"
  | "rate_limited"
  | "stripe_unavailable";

type QuoteRow = {
  id: string;
  job_id: string | null;
  status: string | null;
  quote_number: string | null;
};

type LogRow = {
  bot: string;
  request_id: string;
  job_number: string;
  quote_id: string | null;
  result: PayError | "ok";
  amount_cents: number | null;
  reused: boolean | null;
  dry_run: boolean;
};

export type BotPayLinkDeps = {
  db?: SupabaseClient | null;
  now?: () => Date;
  env?: Record<string, string | undefined>;
  createLink?: (
    db: SupabaseClient,
    input: Parameters<typeof createStripePaymentLink>[1],
  ) => Promise<StripePaymentLink>;
};

/** crm_settings.value is numeric. 1 and the string "on" are the only on values. */
export function botPayLinkEnabled(value: unknown) {
  if (value === "on") return true;
  if (typeof value === "number") return value === 1;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed === "on") return true;
  if (trimmed === "off" || trimmed === "") return false;
  return Number(trimmed) === 1;
}

/** Midnight at the start of the America/Los_Angeles calendar day, as UTC ISO. */
export function pacificDayStart(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour"), pick("minute"), pick("second"));
  const midnight = Date.UTC(pick("year"), pick("month") - 1, pick("day"));
  return new Date(midnight - (asUtc - now.getTime())).toISOString();
}

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function fail(status: number, error: PayError) {
  return json(status, { ok: false, error });
}

function bearer(request: NextRequest) {
  const match = /^Bearer\s+([0-9a-fA-F]{64})\s*$/.exec(request.headers.get("authorization") || "");
  return match?.[1] ?? null;
}

function hashesEqual(presented: string, stored: string) {
  let expected: Buffer;
  try {
    expected = Buffer.from(stored.trim().toLowerCase(), "hex");
  } catch {
    return false;
  }
  const actual = createHash("sha256").update(presented, "utf8").digest();
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function firstName(value: unknown) {
  if (typeof value !== "string") return "";
  const token = value.trim().split(/\s+/)[0] || "";
  if (!token || token.includes("@")) return "";
  return token;
}

function cents(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function amountLabel(amountCents: number) {
  const dollars = Math.trunc(amountCents / 100);
  const remainder = String(Math.abs(amountCents % 100)).padStart(2, "0");
  return `${dollars}.${remainder}`;
}

function checkoutUrl(url: unknown) {
  if (typeof url !== "string" || !url.startsWith("https://checkout.stripe.com/")) return null;
  try {
    return new URL(url).hostname === "checkout.stripe.com" ? url : null;
  } catch {
    return null;
  }
}

function quoteNumberForJob(jobNumber: string) {
  const match = JOB_NUMBER.exec(jobNumber);
  if (!match) return null;
  return `805-${match[1].padStart(4, "0")}`;
}

async function readJson(request: NextRequest) {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return null;
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const body = value as Record<string, unknown>;
    for (const key of Object.keys(body)) {
      if (!BODY_KEYS.has(key)) return null;
    }
    return body;
  } catch {
    return null;
  }
}

async function authenticate(db: SupabaseClient, token: string) {
  const { data, error } = await db
    .from("crm_bot_pay_keys")
    .select("bot,key_sha256,enabled,revoked_at");
  if (error || !Array.isArray(data)) return { error: "unavailable" as const };
  const matches: string[] = [];
  for (const row of data) {
    if (row?.enabled !== true || row.revoked_at != null) continue;
    if (typeof row.bot !== "string" || typeof row.key_sha256 !== "string") continue;
    if (hashesEqual(token, row.key_sha256)) matches.push(row.bot);
  }
  if (matches.length !== 1) return { error: "bad_key" as const };
  return { bot: matches[0] };
}

async function flagOn(db: SupabaseClient) {
  const { data, error } = await db
    .from("crm_settings")
    .select("value")
    .eq("key", "bot_pay_link")
    .maybeSingle();
  if (error) return { error: "unavailable" as const };
  return { on: botPayLinkEnabled(data?.value) };
}

async function requestExists(db: SupabaseClient, requestId: string) {
  const { data, error } = await db
    .from("crm_bot_pay_requests")
    .select("id")
    .eq("request_id", requestId)
    .maybeSingle();
  if (error) return null;
  return Boolean(data);
}

const COUNTED_RESULTS = [
  "ok",
  "not_found",
  "ambiguous",
  "not_a_contract",
  "no_balance",
  "already_paid",
  "legacy_square_hold",
  "stripe_unavailable",
];

async function countRequests(
  db: SupabaseClient,
  filters: Record<string, string | boolean>,
  since: string,
) {
  let query = db
    .from("crm_bot_pay_requests")
    .select("id", { count: "exact", head: true })
    .in("result", COUNTED_RESULTS);
  for (const [column, value] of Object.entries(filters)) query = query.eq(column, value);
  const { count, error } = await query.gte("ts", since);
  if (error || typeof count !== "number") return null;
  return count;
}

async function writeLog(db: SupabaseClient, row: LogRow) {
  const { error } = await db.from("crm_bot_pay_requests").insert(row);
  if (!error) return "logged" as const;
  console.error("[bot-pay-link] log failed", error.code || "unknown");
  return error.code === "23505" ? "duplicate" as const : "failed" as const;
}

async function loadQuote(db: SupabaseClient, quoteNumber: string) {
  const { data, error } = await db
    .from("crm_quotes")
    .select("id,job_id,status,quote_number")
    .eq("quote_number", quoteNumber)
    .is("meta->>deleted_at", null)
    .is("meta->>bookkeeping_deleted_at", null);
  if (error || !Array.isArray(data)) return { error: "unavailable" as const };
  return { rows: data as QuoteRow[] };
}

async function loadFirstName(db: SupabaseClient, jobId: string) {
  const { data, error } = await db
    .from("crm_jobs")
    .select("customer_name")
    .eq("id", jobId)
    .maybeSingle();
  if (error) return null;
  return firstName(data?.customer_name);
}

export async function handleBotPayLink(request: NextRequest, deps: BotPayLinkDeps = {}) {
  const token = bearer(request);
  if (!token) return fail(401, "bad_key");
  const db = deps.db === undefined ? getSupabaseServiceClient() : deps.db;
  if (!db) return fail(401, "bad_key");

  const auth = await authenticate(db, token);
  if (auth.error === "unavailable") return fail(503, "stripe_unavailable");
  if (auth.error || !auth.bot) return fail(401, "bad_key");
  const bot = auth.bot;

  const body = await readJson(request);
  if (!body) return fail(400, "bad_request");
  const requestId = typeof body.request_id === "string" ? body.request_id.toLowerCase() : "";
  const jobNumber = typeof body.job_number === "string" ? body.job_number.trim() : "";
  const dryRun = body.dry_run;
  if (!UUID.test(requestId) || !jobNumber || typeof dryRun !== "boolean" || typeof body.requested_by !== "string") {
    return fail(400, "bad_request");
  }

  const baseLog = {
    bot,
    request_id: requestId,
    job_number: jobNumber,
    quote_id: null,
    amount_cents: null,
    reused: null,
    dry_run: dryRun,
  };

  const finish = async (status: number, error: PayError, extra: Partial<LogRow> = {}) => {
    const logged = await writeLog(db, { ...baseLog, result: error, ...extra });
    if (logged === "duplicate") return fail(400, "bad_request");
    return fail(status, error);
  };

  if (body.requested_by !== bot) return finish(400, "bad_request");

  const flag = await flagOn(db);
  if (flag.error) return finish(503, "stripe_unavailable");
  if (!flag.on) return finish(503, "flag_off");

  const env = deps.env ?? process.env;
  if (env.STRIPE_COLLECTION_ENABLED !== "true") return finish(503, "stripe_unavailable");

  const duplicate = await requestExists(db, requestId);
  if (duplicate === null) return finish(503, "stripe_unavailable");
  if (duplicate) return fail(400, "bad_request");

  const since = pacificDayStart((deps.now ?? (() => new Date()))());
  const botCount = await countRequests(db, { bot, dry_run: dryRun }, since);
  if (botCount === null) return finish(503, "stripe_unavailable");
  const jobCount = dryRun
    ? 0
    : await countRequests(db, { dry_run: false, job_number: jobNumber }, since);
  if (jobCount === null) return finish(503, "stripe_unavailable");
  const botLimit = dryRun ? DRY_RUNS_PER_BOT : REAL_CALLS_PER_BOT;
  if (botCount >= botLimit || jobCount >= REAL_CALLS_PER_JOB) return finish(429, "rate_limited");

  const quoteNumber = quoteNumberForJob(jobNumber);
  if (!quoteNumber) return finish(409, "not_a_contract");

  const quotes = await loadQuote(db, quoteNumber);
  if (quotes.error) return finish(503, "stripe_unavailable");
  if (quotes.rows.length === 0) return finish(404, "not_found");
  if (quotes.rows.length > 1) return finish(409, "ambiguous");
  const quote = quotes.rows[0];
  const status = (quote.status || "").toLowerCase();
  if (status === "paid") return finish(409, "already_paid", { quote_id: quote.id });
  if (status !== "sold" || !quote.job_id) return finish(409, "not_a_contract", { quote_id: quote.id });

  const balance = await db.rpc("stripe_target_balance", {
    p_quote: quote.id,
    p_entry: null,
    p_job: quote.job_id,
  });
  if (balance.error) {
    const ledgerMissing = balance.error.code === "P0001"
      && balance.error.message === "Exact active job ledger is required.";
    return finish(ledgerMissing ? 409 : 503, ledgerMissing ? "not_a_contract" : "stripe_unavailable", {
      quote_id: quote.id,
    });
  }
  const amountCents = cents(balance.data);
  if (amountCents === null) return finish(503, "stripe_unavailable", { quote_id: quote.id });
  if (amountCents <= 0) return finish(409, "no_balance", { quote_id: quote.id, amount_cents: amountCents });

  if (dryRun) {
    // Balance only. Dry run does not create a Checkout Session.
    const logged = await writeLog(db, {
      ...baseLog,
      quote_id: quote.id,
      result: "ok",
      amount_cents: amountCents,
      reused: false,
    });
    if (logged !== "logged") return fail(logged === "duplicate" ? 400 : 503, logged === "duplicate" ? "bad_request" : "stripe_unavailable");
    return json(200, { ok: true, dry_run: true, would_create: true, amount_cents: amountCents });
  }

  const createLink = deps.createLink ?? createStripePaymentLink;
  let link: StripePaymentLink;
  try {
    link = await createLink(db, {
      amountCents,
      title: `Order balance — 805 Shutters (${quote.quote_number || quoteNumber})`,
      quoteId: quote.id,
      jobId: quote.job_id,
      paymentType: "balance",
      legacySquare: "refuse",
    });
  } catch (error) {
    if (error instanceof LegacySquareHoldError) {
      return finish(409, "legacy_square_hold", { quote_id: quote.id, amount_cents: amountCents });
    }
    console.error("[bot-pay-link] link failed");
    return finish(503, "stripe_unavailable", { quote_id: quote.id, amount_cents: amountCents });
  }

  const url = checkoutUrl(link.url);
  if (!url || !link.expiresAt) {
    return finish(503, "stripe_unavailable", {
      quote_id: quote.id,
      amount_cents: amountCents,
      reused: link.reused === true,
    });
  }
  const customerFirst = await loadFirstName(db, quote.job_id);
  if (customerFirst === null) {
    return finish(503, "stripe_unavailable", {
      quote_id: quote.id,
      amount_cents: amountCents,
      reused: link.reused === true,
    });
  }
  const logged = await writeLog(db, {
    ...baseLog,
    quote_id: quote.id,
    result: "ok",
    amount_cents: amountCents,
    reused: link.reused === true,
  });
  if (logged !== "logged") return fail(logged === "duplicate" ? 400 : 503, logged === "duplicate" ? "bad_request" : "stripe_unavailable");
  return json(200, {
    ok: true,
    url,
    amount_cents: amountCents,
    amount: amountLabel(amountCents),
    expires_at: link.expiresAt,
    reused: link.reused === true,
    customer_first: customerFirst,
    request_id: requestId,
  });
}
