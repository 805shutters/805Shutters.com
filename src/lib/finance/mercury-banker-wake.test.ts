import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MercuryTransactionEvent } from "@/lib/finance/mercury";
import {
  bankerWakeBody,
  bankerWakeFromTransaction,
  buildMercuryBankerTestWake,
  MERCURY_BANKER_WAKE_SECRET_ENV,
  MERCURY_BANKER_WAKE_URL_ENV,
  postMercuryBankerWake,
  type BankerWakeKind,
  type BankerWakePayload,
} from "@/lib/finance/mercury-banker-wake";

const SECRET = "banker-wake-test-secret";
const URL = "https://api2.cursor.sh/automations/webhook/wake-fixture";
const ACCOUNT_NUMBER = "123456789012";
const TRANSACTION = "txn-credit-1";

function event(type: MercuryTransactionEvent["type"] = "transaction.created", resourceId = TRANSACTION): MercuryTransactionEvent {
  return { id: "evt-1", type, resourceId, mergePatch: {} };
}

function credit(extra: Record<string, unknown> = {}) {
  return {
    amount: 40,
    status: "sent",
    kind: "externalTransfer",
    counterpartyName: "Jane Doe",
    ...extra,
  };
}

function wake(kind: BankerWakeKind, extra: Partial<BankerWakePayload> = {}): BankerWakePayload {
  return {
    eventType: "transaction.created",
    transactionId: TRANSACTION,
    status: "sent",
    amount: 40,
    accountLast4: "9012",
    checkNumber: null,
    counterpartyName: "Jane Doe",
    kind,
    ...extra,
  };
}

describe("banker wake body", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sends the bearer token, keeps the signature, and puts context in the body", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("accepted", { status: 200 }));
    const payload = wake("checkDeposit", { checkNumber: "1008", amount: 1250.5, eventType: "transaction.updated" });
    const result = await postMercuryBankerWake(payload, {
      [MERCURY_BANKER_WAKE_URL_ENV]: URL,
      [MERCURY_BANKER_WAKE_SECRET_ENV]: SECRET,
    }, fetchImpl);
    expect(result).toEqual({ status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [target, init] = fetchImpl.mock.calls[0] as [URL, RequestInit];
    expect(String(target)).toBe(URL);
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    const signature = headers.get("x-805-banker-signature") || "";
    const timestamp = signature.match(/^t=(\d+),v1=([a-f0-9]{64})$/);
    expect(timestamp).not.toBeNull();
    const raw = String(init.body);
    const digest = createHmac("sha256", SECRET).update(`${timestamp?.[1]}.${raw}`).digest("hex");
    expect(timestamp?.[2]).toBe(digest);
    const body = JSON.parse(raw) as Record<string, unknown>;
    expect(body.context).toBe(
      `MERCURY BANK EVENT | transaction.updated | ${TRANSACTION} | sent | $1250.50 | acct ••9012 | check #1008 | Jane Doe`,
    );
    expect(body.kind).toBe("checkDeposit");
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(ACCOUNT_NUMBER);
    expect(raw).not.toContain(URL);
    expect(console.info).toHaveBeenCalledWith({ bankerWake: "ok", status: 200 });
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(URL);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(SECRET);
  });

  it("omits missing context parts and refuses a full account number in accountLast4", () => {
    const raw = bankerWakeBody(wake("otherCredit", { accountLast4: null, checkNumber: null, counterpartyName: null }));
    expect(JSON.parse(raw).context).toBe(`MERCURY BANK EVENT | transaction.created | ${TRANSACTION} | sent | $40.00`);
    const leaked = bankerWakeBody(wake("otherCredit", { accountLast4: ACCOUNT_NUMBER }));
    expect(leaked).not.toContain(ACCOUNT_NUMBER);
    expect(JSON.parse(leaked).accountLast4).toBeNull();
  });

  it("treats a non-2xx response as a failure and logs only the status", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("no", { status: 401 }));
    await expect(postMercuryBankerWake(wake("stripePayout"), {
      [MERCURY_BANKER_WAKE_URL_ENV]: URL,
      [MERCURY_BANKER_WAKE_SECRET_ENV]: SECRET,
    }, fetchImpl)).rejects.toThrow("Mercury banker wake failed.");
    expect(console.info).toHaveBeenCalledWith({ bankerWake: "failed", status: 401 });
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(URL);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(SECRET);
  });

  it("logs a skip when the wake URL or secret is unset and does not call out", async () => {
    const fetchImpl = vi.fn();
    const missing = await postMercuryBankerWake(wake("otherCredit"), {}, fetchImpl);
    expect(missing).toEqual({ status: 0, skipped: "unconfigured" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith({ bankerWake: "skipped", status: null });
  });
});

describe("banker wake scope", () => {
  it.each(["sent", "cleared"] as const)("wakes a positive %s credit that is not a check", (status) => {
    const stripe = bankerWakeFromTransaction(event("transaction.updated"), credit({
      status,
      counterpartyName: "STRIPE",
      bankDescription: "STRIPE PAYOUT",
      accountNumber: ACCOUNT_NUMBER,
      note: SECRET,
      accountId: "acct-fixture",
    }));
    expect(stripe).toMatchObject({
      eventType: "transaction.updated",
      transactionId: TRANSACTION,
      status,
      amount: 40,
      accountLast4: "9012",
      kind: "stripePayout",
      counterpartyName: "STRIPE",
    });
    const body = bankerWakeBody(stripe!);
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain(ACCOUNT_NUMBER);
    expect(body).not.toContain("acct-fixture");

    expect(bankerWakeFromTransaction(event(), credit({
      status,
      counterpartyName: "Square, Inc.",
    }))?.kind).toBe("squarePayout");
    expect(bankerWakeFromTransaction(event(), credit({
      status,
      kind: "other",
      bankDescription: "SQ *805 SHUTTERS",
      counterpartyName: "CARD",
    }))?.kind).toBe("squarePayout");
    expect(bankerWakeFromTransaction(event(), credit({
      status,
      kind: "creditCardCredit",
      counterpartyName: "Mercury",
    }))?.kind).toBe("cardPayout");
    expect(bankerWakeFromTransaction(event(), credit({
      status,
      kind: "other",
      bankDescription: "CARD PAYOUT",
      counterpartyName: "Processor",
    }))?.kind).toBe("cardPayout");
    expect(bankerWakeFromTransaction(event(), credit({
      status,
      kind: "incomingDomesticWire",
      counterpartyName: "Jane Doe",
    }))?.kind).toBe("otherCredit");
    expect(bankerWakeFromTransaction(event(), credit({
      status,
      kind: "checkDeposit",
      counterpartyName: "STRIPE",
      checkNumber: "1008",
    }))?.kind).toBe("checkDeposit");
  });

  it("reads a nested bank description when classifying a payout", () => {
    const wake = bankerWakeFromTransaction(event(), credit({
      counterpartyName: "Transfer",
      details: { bankDescription: "Stripe Payments Company" },
    }));
    expect(wake?.kind).toBe("stripePayout");
  });

  it("does not wake pending credits or debits", () => {
    expect(bankerWakeFromTransaction(event(), credit({ status: "pending", counterpartyName: "STRIPE" }))).toBeNull();
    expect(bankerWakeFromTransaction(event(), credit({ status: "pending", kind: "checkDeposit" }))).toBeNull();
    expect(bankerWakeFromTransaction(event(), credit({ status: "failed", counterpartyName: "STRIPE" }))).toBeNull();
    expect(bankerWakeFromTransaction(event(), credit({ status: "reversed", kind: "creditCardCredit" }))).toBeNull();
    expect(bankerWakeFromTransaction(event(), credit({ amount: -40, status: "sent", counterpartyName: "STRIPE" }))).toBeNull();
    expect(bankerWakeFromTransaction(event(), credit({ amount: 0, status: "cleared", counterpartyName: "SQUARE" }))).toBeNull();
    expect(bankerWakeFromTransaction(event(), credit({
      amount: -1,
      status: "sent",
      kind: "checkDeposit",
    }))).toBeNull();
  });

  it("still wakes a failed or reversed check deposit", () => {
    expect(bankerWakeFromTransaction(event(), credit({ status: "failed", kind: "checkDeposit" }))?.kind).toBe("checkDeposit");
    expect(bankerWakeFromTransaction(event("transaction.updated"), credit({ status: "reversed", kind: "checkDeposit" }))?.status).toBe("reversed");
  });

  it("builds the fixed test wake without an account number", () => {
    const now = new Date("2026-12-02T23:23:00.000Z");
    const payload = buildMercuryBankerTestWake(now);
    expect(payload).toEqual({
      eventType: "transaction.created",
      transactionId: `test-wake-${Math.floor(now.getTime() / 1000)}`,
      status: "sent",
      amount: 0.01,
      accountLast4: null,
      checkNumber: null,
      counterpartyName: "TEST WAKE DO NOT RECORD",
      kind: "test",
    });
    const body = bankerWakeBody(payload);
    expect(body).toContain("TEST WAKE DO NOT RECORD");
    expect(body).toContain("$0.01");
    expect(body).not.toContain("••");
  });
});
