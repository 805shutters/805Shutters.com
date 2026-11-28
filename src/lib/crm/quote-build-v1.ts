import { createHash } from "node:crypto";
import { calculateCustomerCharges, customerChargeEligible } from "@/lib/quote/customer-charges";

export class QuoteBuildError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "QuoteBuildError";
    this.status = status;
  }
}

/**
 * quote-build-v1 is the payload the Quote Builder sends when it creates a CRM
 * quote draft (front door `/api/crm/quote-front-door/draft` and
 * `POST /api/crm/sales-quotes/v2`, both of which call `create_quote_v2_draft`).
 *
 * Shutter shipping is optional. The quoter computes the amount and sends it.
 * This module does not look up an Onyx or Norman rate. A missing shipping
 * field leaves the draft unchanged. A shipping row on a shade quote is
 * rejected: shades keep the automatic $25 installation and $14 shipping per
 * shade unit, and a second shipping row would double-count that charge.
 */

export const QUOTE_BUILD_SCHEMA = "quote-build-v1" as const;

/** One shipping row on a quote. Above this, the amount is refused as not a sane shutter shipping charge. */
export const QUOTE_BUILD_SHIPPING_MAX_CENTS = 200_000;

const SHIPPING_PRODUCT_TYPE = "Shipping";
const MERCHANDISE_MAX_CENTS = 100_000_000;

export type QuoteBuildLine = {
  productType: string;
  manufacturer: string;
  productId: string;
  program: string;
  quantity: number;
  merchandiseCents: number;
};

export type QuoteBuildShipping = {
  schema: typeof QUOTE_BUILD_SCHEMA;
  amount: string;
  amountCents: number;
  manufacturer: string;
  basis: "per_line";
  lineCount: number;
};

export type QuoteBuildV1 = {
  schema: typeof QUOTE_BUILD_SCHEMA | null;
  lines: QuoteBuildLine[];
  shipping: QuoteBuildShipping | null;
};

export type QuoteBuildTotals = {
  merchandise: string;
  installation: string;
  shadeShipping: string;
  shutterShipping: string;
  total: string;
  shippingLine: {
    productType: typeof SHIPPING_PRODUCT_TYPE;
    amount: string;
    manufacturer: string;
    basis: "per_line";
    lineCount: number;
    lineId: string | null;
  } | null;
};

export type QuoteBuildDb = {
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
  from?(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        limit(count: number): Promise<{ data: unknown[] | null; error: { message: string } | null }>;
      };
    };
  };
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function stableQuoteBuildUuid(key: string) {
  const hex = createHash("sha256").update(key).digest("hex").split("");
  hex[12] = "8";
  hex[16] = ((parseInt(hex[16]!, 16) & 3) | 8).toString(16);
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function quoteBuildShippingLineId(quoteId: string) {
  return stableQuoteBuildUuid(`quote-build-v1:${quoteId}:shipping-line`);
}

export function quoteBuildShippingDesignId(quoteId: string) {
  return stableQuoteBuildUuid(`quote-build-v1:${quoteId}:shipping-design`);
}

export function quoteBuildShippingIdempotencyKey(quoteId: string) {
  return `qbship.${quoteId.replace(/-/g, "")}`;
}

export function quoteBuildShippingPriceRequestId(quoteId: string, revision: number) {
  return stableQuoteBuildUuid(`quote-build-v1:${quoteId}:shipping-price:${revision}`);
}

function dollars(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  return `${sign}${Math.trunc(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

function moneyCents(value: unknown, label: string, maximum: number) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new QuoteBuildError(400, `${label} must be zero or more.`);
    const cents = Math.round(value * 100);
    if (Math.abs(value * 100 - cents) > 0.000001) throw new QuoteBuildError(400, `${label} must be exact cents.`);
    if (cents > maximum) throw new QuoteBuildError(400, `${label} is above the maximum of ${dollars(maximum)}.`);
    return cents;
  }
  if (typeof value !== "string" || !/^\d{1,10}\.\d{2}$/.test(value.trim())) {
    throw new QuoteBuildError(400, `${label} must be a non-negative dollar amount with cents.`);
  }
  const cents = Number(value.trim().replace(".", ""));
  if (!Number.isSafeInteger(cents) || cents > maximum) {
    throw new QuoteBuildError(400, `${label} is above the maximum of ${dollars(maximum)}.`);
  }
  return cents;
}

function text(value: unknown, label: string, maximum: number) {
  if (typeof value !== "string") throw new QuoteBuildError(400, `${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maximum) throw new QuoteBuildError(400, `${label} must be 1-${maximum} characters.`);
  return trimmed;
}

export function parseQuoteBuildV1(body: unknown): QuoteBuildV1 {
  const source = record(body) ?? {};
  if ("schema" in source && source.schema != null && source.schema !== QUOTE_BUILD_SCHEMA) {
    throw new QuoteBuildError(400, `schema must be ${QUOTE_BUILD_SCHEMA}.`);
  }
  const lines = parseLines(source.lines);
  const shipping = parseShipping(source.shipping, lines.length);
  return {
    schema: source.schema === QUOTE_BUILD_SCHEMA ? QUOTE_BUILD_SCHEMA : null,
    lines,
    shipping,
  };
}

function parseLines(value: unknown): QuoteBuildLine[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new QuoteBuildError(400, "lines must be a list.");
  if (value.length > 40) throw new QuoteBuildError(400, "A quote can contain at most 40 lines.");
  return value.map((item, index) => {
    const line = record(item);
    if (!line) throw new QuoteBuildError(400, `lines[${index}] must be an object.`);
    const quantity = line.quantity == null ? 1 : Number(line.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
      throw new QuoteBuildError(400, `lines[${index}].quantity must be a whole number from 1 to 1000.`);
    }
    const merchandise = line.merchandise == null && line.amount == null
      ? 0
      : moneyCents(line.merchandise ?? line.amount, `lines[${index}].merchandise`, MERCHANDISE_MAX_CENTS);
    return {
      productType: text(line.productType ?? line.product_type ?? "", `lines[${index}].productType`, 200),
      manufacturer: typeof line.manufacturer === "string" ? line.manufacturer.trim() : "",
      productId: typeof (line.productId ?? line.product_id) === "string" ? String(line.productId ?? line.product_id).trim() : "",
      program: typeof line.program === "string" ? line.program.trim() : "",
      quantity,
      merchandiseCents: merchandise,
    };
  });
}

function parseShipping(value: unknown, lineCount: number): QuoteBuildShipping | null {
  if (value == null) return null;
  const shipping = record(value);
  if (!shipping) throw new QuoteBuildError(400, "shipping must be an object.");
  if (shipping.basis !== "per_line") throw new QuoteBuildError(400, "shipping.basis must be per_line.");
  const count = Number(shipping.lineCount ?? shipping.line_count);
  if (!Number.isInteger(count) || count < 1 || count > 40) {
    throw new QuoteBuildError(400, "shipping.lineCount must be a whole number from 1 to 40.");
  }
  if (lineCount > 0 && count !== lineCount) {
    throw new QuoteBuildError(400, "shipping.lineCount must match the number of lines in the quote.");
  }
  const amountCents = moneyCents(shipping.amount, "shipping.amount", QUOTE_BUILD_SHIPPING_MAX_CENTS);
  return {
    schema: QUOTE_BUILD_SCHEMA,
    amount: dollars(amountCents),
    amountCents,
    manufacturer: text(shipping.manufacturer, "shipping.manufacturer", 80),
    basis: "per_line",
    lineCount: count,
  };
}

export function quoteBuildShadeShippingError(
  build: QuoteBuildV1,
  context: { manufacturer?: string; category?: string } = {},
) {
  if (!build.shipping) return null;
  const quoteIdentity = `${context.manufacturer ?? ""} ${context.category ?? ""}`;
  const shadeQuote = customerChargeEligible(quoteIdentity)
    || build.lines.some((line) => customerChargeEligible(`${line.productType} ${line.productId}`, line.program));
  if (!shadeQuote) return null;
  return "Shade shipping stays the automatic $25 installation and $14 shipping per shade unit. quote-build-v1 does not accept a shipping row on a shade quote.";
}

export function quoteBuildTotals(build: QuoteBuildV1, quoteId: string | null = null): QuoteBuildTotals {
  const shadeError = quoteBuildShadeShippingError(build);
  if (shadeError) throw new QuoteBuildError(400, shadeError);
  let merchandise = 0;
  let installation = 0;
  let shadeShipping = 0;
  for (const line of build.lines) {
    merchandise += line.merchandiseCents;
    const charges = calculateCustomerCharges({
      product: `${line.productType} ${line.productId}`,
      program: line.program,
      physicalUnitsPerWindow: 1,
      quantity: line.quantity,
    });
    if (charges) {
      installation += Math.round(charges.installationTotal * 100);
      shadeShipping += Math.round(charges.shippingTotal * 100);
    }
  }
  const shutterShipping = build.shipping?.amountCents ?? 0;
  return {
    merchandise: dollars(merchandise),
    installation: dollars(installation),
    shadeShipping: dollars(shadeShipping),
    shutterShipping: dollars(shutterShipping),
    total: dollars(merchandise + installation + shadeShipping + shutterShipping),
    shippingLine: build.shipping
      ? {
          productType: SHIPPING_PRODUCT_TYPE,
          amount: build.shipping.amount,
          manufacturer: build.shipping.manufacturer,
          basis: "per_line",
          lineCount: build.shipping.lineCount,
          lineId: quoteId ? quoteBuildShippingLineId(quoteId) : null,
        }
      : null,
  };
}

export function storedQuoteBuildShipping(value: unknown): QuoteBuildShipping | null {
  const source = record(value);
  if (!source) return null;
  const shipping = record(source.shipping) ?? source;
  if (shipping.schema !== QUOTE_BUILD_SCHEMA || shipping.basis !== "per_line") return null;
  try {
    return parseShipping(shipping, 0);
  } catch {
    return null;
  }
}

export function shippingStructureOperations(quoteId: string, shipping: QuoteBuildShipping) {
  const lineItemId = quoteBuildShippingLineId(quoteId);
  const note = `${shipping.manufacturer} shipping, per line, ${shipping.lineCount} ${shipping.lineCount === 1 ? "line" : "lines"}`;
  return [
    {
      type: "line.create",
      lineItemId,
      patch: {
        roomName: "Shipping",
        productType: SHIPPING_PRODUCT_TYPE,
        widthWhole: 0,
        widthFraction: "0",
        heightWhole: 0,
        heightFraction: "0",
        quantity: 1,
        sortOrder: 10000,
      },
    },
    {
      type: "design.upsert",
      lineItemId,
      designId: quoteBuildShippingDesignId(quoteId),
      variant: "A",
      selectDesign: true,
      patch: {
        productType: SHIPPING_PRODUCT_TYPE,
        supplier: shipping.manufacturer,
        notes: note,
        optionsJson: {
          quote_build_schema: QUOTE_BUILD_SCHEMA,
          shipping_basis: shipping.basis,
          shipping_line_count: shipping.lineCount,
          shipping_manufacturer: shipping.manufacturer,
        },
      },
    },
  ];
}

export function isQuoteBuildShippingRpc(fn: string, args: Record<string, unknown>, actorId?: string) {
  const quoteId = typeof args.p_quote_id === "string" ? args.p_quote_id : "";
  if (!quoteId || (actorId && args.p_actor_id !== actorId)) return false;
  if (fn === "mutate_quote_v2_structure") {
    if (args.p_idempotency_key !== quoteBuildShippingIdempotencyKey(quoteId)) return false;
    if (args.p_expected_revision !== 1 || !Array.isArray(args.p_operations) || args.p_operations.length !== 2) return false;
    const expected = shippingStructureOperations(quoteId, {
      schema: QUOTE_BUILD_SCHEMA,
      amount: "0.00",
      amountCents: 0,
      manufacturer: "placeholder",
      basis: "per_line",
      lineCount: 1,
    });
    const actual = args.p_operations as Array<Record<string, unknown>>;
    const created = actual[0];
    const designed = actual[1];
    if (!created || !designed) return false;
    const createdPatch = record(created.patch);
    const designedPatch = record(designed.patch);
    return created.type === "line.create"
      && created.lineItemId === expected[0].lineItemId
      && createdPatch?.productType === SHIPPING_PRODUCT_TYPE
      && createdPatch.quantity === 1
      && designed.type === "design.upsert"
      && designed.lineItemId === expected[1].lineItemId
      && designed.variant === "A"
      && designed.selectDesign === true
      && typeof designedPatch?.supplier === "string"
      && designedPatch.supplier.trim().length > 0
      && designedPatch.productType === SHIPPING_PRODUCT_TYPE;
  }
  if (fn === "set_sales_quote_line_price") {
    const revision = typeof args.p_expected_revision === "number" ? args.p_expected_revision : Number(args.p_expected_revision);
    const price = typeof args.p_unit_price === "number" ? args.p_unit_price : Number(args.p_unit_price);
    const cents = Math.round(price * 100);
    return Number.isInteger(revision)
      && revision >= 1
      && args.p_line_item_id === quoteBuildShippingLineId(quoteId)
      && args.p_variant === "A"
      && args.p_request_id === quoteBuildShippingPriceRequestId(quoteId, revision)
      && args.p_reapply !== true
      && Number.isFinite(price)
      && price >= 0
      && Math.abs(price * 100 - cents) < 0.000001
      && cents <= QUOTE_BUILD_SHIPPING_MAX_CENTS;
  }
  return false;
}

function rpcData(data: unknown) {
  const row = Array.isArray(data) ? data[0] : data;
  return record(row);
}

export async function writeQuoteBuildShipping(
  db: QuoteBuildDb,
  input: { quoteId: string; actorId: string; shipping: QuoteBuildShipping },
) {
  const mutated = await db.rpc("mutate_quote_v2_structure", {
    p_quote_id: input.quoteId,
    p_expected_revision: 1,
    p_idempotency_key: quoteBuildShippingIdempotencyKey(input.quoteId),
    p_actor_id: input.actorId,
    p_operations: shippingStructureOperations(input.quoteId, input.shipping),
  });
  if (mutated.error) throw new QuoteBuildError(502, "The shipping line could not be saved on the draft.");
  const mutation = rpcData(mutated.data);
  const revision = Number(mutation?.revision);
  if (!Number.isInteger(revision) || revision < 1) {
    throw new QuoteBuildError(502, "The shipping line save returned no revision.");
  }
  return priceQuoteBuildShipping(db, { ...input, expectedRevision: revision });
}

function quoteStatus(value: unknown): "draft" | "stale" | "priced" | "blocked" {
  if (value === "priced" || value === "blocked" || value === "stale" || value === "draft") return value;
  return "blocked";
}

export async function priceQuoteBuildShipping(
  db: QuoteBuildDb,
  input: { quoteId: string; actorId: string; expectedRevision: number; shipping: QuoteBuildShipping },
): Promise<{ revision: number; quoteV2Status: "draft" | "stale" | "priced" | "blocked" }> {
  const priced = await db.rpc("set_sales_quote_line_price", {
    p_quote_id: input.quoteId,
    p_line_item_id: quoteBuildShippingLineId(input.quoteId),
    p_variant: "A",
    p_unit_price: Number(input.shipping.amount),
    p_actor_id: input.actorId,
    p_expected_revision: input.expectedRevision,
    p_request_id: quoteBuildShippingPriceRequestId(input.quoteId, input.expectedRevision),
  });
  if (priced.error) throw new QuoteBuildError(502, "The shipping amount could not be added to the quote total.");
  const result = rpcData(priced.data);
  const revision = Number(result?.revision);
  if (!Number.isInteger(revision) || revision < 1) {
    throw new QuoteBuildError(502, "The shipping amount save returned no revision.");
  }
  return { revision, quoteV2Status: quoteStatus(result?.quoteStatus) };
}

export async function restoreQuoteBuildShipping(
  db: QuoteBuildDb,
  input: { quoteId: string; actorId: string; revision: number },
) {
  if (typeof db.from !== "function") return null;
  const read = await db.from("sales_quotes").select("front_door_readback").eq("id", input.quoteId).limit(1);
  if (read.error) throw new QuoteBuildError(502, "The saved shipping row could not be read.");
  const row = Array.isArray(read.data) ? record(read.data[0]) : null;
  const shipping = storedQuoteBuildShipping(row?.front_door_readback);
  if (!shipping) return null;
  return priceQuoteBuildShipping(db, { ...input, expectedRevision: input.revision, shipping });
}
