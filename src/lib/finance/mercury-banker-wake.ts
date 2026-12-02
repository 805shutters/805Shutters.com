import { createHmac } from "node:crypto";
import { CHECK_DEPOSIT_KIND, exactCents, isPlainObject, type MercuryTransactionEvent } from "@/lib/finance/mercury";

/** Optional banker wake. Unset means the webhook does not call out. */
export const MERCURY_BANKER_WAKE_URL_ENV = "MERCURY_BANKER_WAKE_URL";
export const MERCURY_BANKER_WAKE_SECRET_ENV = "MERCURY_BANKER_WAKE_SECRET";
export const MERCURY_BANKER_WAKE_SIGNATURE_HEADER = "X-805-Banker-Signature";

const WAKE_STATUSES = new Set(["sent", "cleared", "failed", "reversed"]);
const ACCOUNT_NUMBER_KEYS = ["accountNumber", "account_number", "bankAccountNumber", "bank_account_number"] as const;
const CHECK_NUMBER_KEYS = ["checkNumber", "check_number"] as const;
const NESTED_KEYS = ["details", "checkDeposit", "check"] as const;

export type BankerWakePayload = {
  eventType: "transaction.created" | "transaction.updated";
  transactionId: string;
  status: string;
  amount: number;
  accountLast4: string | null;
  checkNumber: string | null;
  counterpartyName: string | null;
};

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** Last four digits of a bank account number. UUIDs and full numbers are not returned. */
export function accountLast4(value: unknown): string | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1000 && value <= 9_999_999_999_999_999) {
    return String(value).slice(-4);
  }
  const raw = text(value);
  if (!raw || raw.includes("-")) return null;
  if (/[a-z]/i.test(raw.replace(/[x*]/gi, ""))) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4 || digits.length > 17) return null;
  return digits.slice(-4);
}

function nestedValue(source: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const found = text(source[key]);
    if (found) return found.slice(0, 40);
  }
  for (const key of NESTED_KEYS) {
    const child = source[key];
    if (!isPlainObject(child)) continue;
    const found = nestedValue(child, keys);
    if (found) return found;
  }
  return null;
}

function nestedLast4(source: Record<string, unknown>): string | null {
  for (const key of ACCOUNT_NUMBER_KEYS) {
    const found = accountLast4(source[key]);
    if (found) return found;
  }
  for (const key of NESTED_KEYS) {
    const child = source[key];
    if (!isPlainObject(child)) continue;
    const found = nestedLast4(child);
    if (found) return found;
  }
  return null;
}

/**
 * Wake body for a check deposit Mercury has sent, cleared, failed, or reversed.
 * Pending and non-check credits return null. The body has no secret and no full account number.
 */
export function bankerWakeFromTransaction(event: MercuryTransactionEvent, raw: Record<string, unknown>): BankerWakePayload | null {
  const status = text(raw.status)?.toLowerCase() ?? null;
  if (text(raw.kind) !== CHECK_DEPOSIT_KIND || !status || !WAKE_STATUSES.has(status)) return null;
  const cents = exactCents(raw.amount);
  if (cents === null || cents <= 0) return null;
  return {
    eventType: event.type,
    transactionId: event.resourceId,
    status,
    amount: cents / 100,
    accountLast4: nestedLast4(raw),
    checkNumber: nestedValue(raw, CHECK_NUMBER_KEYS),
    counterpartyName: text(raw.counterpartyName),
  };
}

/** `t=<unix>,v1=<hex>` HMAC-SHA256 over `timestamp + "." + raw JSON`. */
export function signMercuryBankerWake(raw: string, secret: string, now = Date.now()): string {
  const timestamp = Math.floor(now / 1000).toString();
  const digest = createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

export function bankerWakeBody(payload: BankerWakePayload): string {
  return JSON.stringify({
    eventType: payload.eventType,
    transactionId: payload.transactionId,
    status: payload.status,
    amount: payload.amount,
    accountLast4: payload.accountLast4,
    checkNumber: payload.checkNumber,
    counterpartyName: payload.counterpartyName,
  });
}

/**
 * POST the wake when both env vars are set. Missing URL or secret is a skip.
 * Throws on a failed call so the webhook can log it and still acknowledge Mercury.
 */
export async function postMercuryBankerWake(
  payload: BankerWakePayload,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = env[MERCURY_BANKER_WAKE_URL_ENV]?.trim() || "";
  const secret = env[MERCURY_BANKER_WAKE_SECRET_ENV]?.trim() || "";
  if (!url || !secret) return;
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error("Mercury banker wake failed.");
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    throw new Error("Mercury banker wake failed.");
  }
  const raw = bankerWakeBody(payload);
  const response = await fetchImpl(target, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [MERCURY_BANKER_WAKE_SIGNATURE_HEADER]: signMercuryBankerWake(raw, secret),
    },
    body: raw,
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error("Mercury banker wake failed.");
}
