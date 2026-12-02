import { createHmac, timingSafeEqual } from "node:crypto";

/** Supports raw-body hex HMAC and Mercury's timestamped `t=<unix>,v1=<hex>` format. */
export const MERCURY_SIGNATURE_HEADER = "mercury-signature";
export const MERCURY_WEBHOOK_SECRET_ENV = "MERCURY_WEBHOOK_SECRET";
const MAX_SKEW_SECONDS = 5 * 60;

/** Published TransactionKind value for a deposited check. */
export const CHECK_DEPOSIT_KIND = "checkDeposit";

export type MercuryTransactionEvent = {
  id: string;
  type: "transaction.created" | "transaction.updated";
  resourceId: string;
  mergePatch: Record<string, unknown>;
};

export type MercuryRead =
  | { kind: "ignore"; type: string }
  | { kind: "invalid" }
  | { kind: "transaction"; event: MercuryTransactionEvent };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Empty secret returns false. The route must reject a missing secret with
 * 503 before calling this, so a configuration gap is not reported as 401.
 */
export function verifyMercurySignature(
  raw: string | Uint8Array,
  header: string,
  secret: string,
  now = Date.now(),
): boolean {
  if (!secret || !header) return false;
  // The exact-body hex format is required by the configured caller. Keep the
  // timestamped provider format below for existing Mercury deliveries.
  if (/^[a-f0-9]{64}$/i.test(header)) {
    const expected = createHmac("sha256", secret).update(raw).digest();
    return timingSafeEqual(expected, Buffer.from(header, "hex"));
  }
  const parts = header.split(",").map((part) => {
    const index = part.indexOf("=");
    if (index === -1) return ["", ""] as const;
    return [part.slice(0, index).trim(), part.slice(index + 1).trim()] as const;
  });
  const timestamp = parts.find(([key]) => key === "t")?.[1];
  if (!timestamp || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest();
  return parts.some(([key, value]) => {
    if (key !== "v1" || !/^[a-f0-9]{64}$/i.test(value)) return false;
    const provided = Buffer.from(value, "hex");
    return provided.length === expected.length && timingSafeEqual(expected, provided);
  });
}

function eventType(record: Record<string, unknown>): string | null {
  const resource = text(record.resourceType);
  const operation = text(record.operationType);
  if (resource && operation) {
    const verb =
      operation === "create" ? "created" : operation === "update" ? "updated" : operation === "delete" ? "deleted" : operation;
    return `${resource}.${verb}`;
  }
  return text(record.type) || text(record.eventType);
}

/** Mercury event bodies follow the Events API: resourceType, operationType, and mergePatch. */
export function readMercuryEvent(value: unknown): MercuryRead {
  if (!isPlainObject(value)) return { kind: "invalid" };
  const type = eventType(value);
  if (!type) return { kind: "invalid" };
  if (type !== "transaction.created" && type !== "transaction.updated") return { kind: "ignore", type };
  const patchValue = value.mergePatch ?? value.merge_patch ?? {};
  if (!isPlainObject(patchValue)) return { kind: "invalid" };
  const id = text(value.id);
  const resourceId = text(value.resourceId) || text(value.resource_id) || text(patchValue.id);
  if (!id || !resourceId) return { kind: "invalid" };
  return {
    kind: "transaction",
    event: {
      id,
      type,
      resourceId,
      mergePatch: patchValue,
    },
  };
}

/** RFC 7396 JSON Merge Patch. Null deletes a key. Nested objects merge. */
export function mergeJsonPatch(target: unknown, patch: unknown): Record<string, unknown> {
  const base = isPlainObject(target) ? { ...target } : {};
  if (!isPlainObject(patch)) return base;
  for (const [key, value] of Object.entries(patch)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (value === null) {
      delete base[key];
      continue;
    }
    base[key] = isPlainObject(value) ? mergeJsonPatch(base[key], value) : value;
  }
  return base;
}

/** Cents, or null when the value is not a finite decimal amount. */
export function exactCents(value: unknown): number | null {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric)) return null;
  const cents = Math.round(numeric * 100);
  if (Math.abs(numeric * 100 - cents) > 1e-6) return null;
  return cents;
}
