import type { SupabaseClient } from "@supabase/supabase-js";
import { brandIdentity } from "@/lib/brand-identity";
import { customerQuoteOptions, customerQuoteProductName, customerQuoteText } from "@/lib/crm/customer-quote-branding";
import { describeDesign, type PublicQuote, type PublicQuoteDesignOption, type PublicQuoteLine } from "@/lib/crm/public-quote";
import { unavailableQuotePaymentState } from "@/lib/crm/quote-payment-state";
import type { QuoteAdjustments } from "@/lib/crm/quote-money";
import type { CrmQuoteDesign } from "@/lib/crm/types";
import { IN_HOUSE_SCHEDULE, paymentSchedule, scheduleAmounts } from "@/lib/crm/payment-schedule";
import { legacyDesignBreakdown, mapLegacyProductId } from "@/lib/crm/sales-quote-send";
import { originalContractLineTotal } from "@/lib/quote/contract-line-pricing";
import { shutterIllustrationGeometry } from "@/lib/quote/shutter-illustration-geometry";
import {
  hasCompletePersistedDesignSelections,
  projectPersistedDesignSelections,
} from "@/lib/quote-v2/selected-design";
import { getQuoteDesignDetails } from "@mts/lib/quoteDesignDetails";
import { getQuoteType } from "@mts/lib/quoteType";
import {
  calculateLineItemDesignTotal,
  calculateQuoteDesignSubtotal,
  calculateQuoteFixedCharges,
  calculateQuoteTotalBreakdown,
  parseQuoteAdminControls,
  selectedQuoteTotalDesigns,
  type QuoteTotalDesign,
} from "@mts/lib/quoteTotals";
import type { SalesQuoteDesign, SalesQuoteLineItem } from "@mts/types/quote";

/** The sales-quote PDF may only read these three tables. */
export const SALES_QUOTE_PDF_TABLES = ["sales_quotes", "sales_quote_line_items", "sales_quote_designs"] as const;

export class SalesQuoteContractUnavailable extends Error {
  constructor() {
    super("Sales quote contract could not be read.");
    this.name = "SalesQuoteContractUnavailable";
  }
}

export type SalesQuoteReadResult = { data: unknown; error: { message: string } | null };

export type SalesQuoteReadQuery = PromiseLike<SalesQuoteReadResult> & {
  eq(column: string, value: string): SalesQuoteReadQuery;
  is(column: string, value: null): SalesQuoteReadQuery;
  in(column: string, values: readonly string[]): SalesQuoteReadQuery;
  order(column: string, options?: { ascending?: boolean }): SalesQuoteReadQuery;
  maybeSingle(): Promise<SalesQuoteReadResult>;
};

export type SalesQuoteReadDb = {
  from(table: string): {
    select(columns: string): SalesQuoteReadQuery;
  };
};

type NotedDesign = SalesQuoteDesign & { customer_notes?: unknown };

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function money(value: unknown) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? round2(number) : 0;
}

/** Same whole-plus-fraction split as the quote measurement helper. */
function measurementDecimal(whole: unknown, fraction: unknown) {
  const wholeValue = Number(whole) || 0;
  const text = String(fraction ?? "");
  if (!text || text === "0") return wholeValue;
  const [numerator, denominator] = text.split("/").map(Number);
  if (!numerator || !denominator) return wholeValue;
  return wholeValue + numerator / denominator;
}

function failed(error: { message: string } | null) {
  if (error) throw new SalesQuoteContractUnavailable();
}

function rows<T>(data: unknown): T[] {
  return Array.isArray(data) ? data as T[] : [];
}

/** Expose select on the contract tables and nothing else. */
export function asSalesQuoteReadDb(client: { from(table: string): { select(columns: string): SalesQuoteReadQuery } }): SalesQuoteReadDb {
  const allowed = new Set<string>(SALES_QUOTE_PDF_TABLES);
  return {
    from(table: string) {
      if (!allowed.has(table)) throw new SalesQuoteContractUnavailable();
      const source = client.from(table);
      return {
        select(columns: string) {
          return source.select(columns);
        },
      };
    },
  };
}

export function asSalesQuoteReadClient(client: SupabaseClient): SalesQuoteReadDb {
  return asSalesQuoteReadDb(client as unknown as { from(table: string): { select(columns: string): SalesQuoteReadQuery } });
}

function contractQuoteNumber(quote: Record<string, unknown>) {
  const number = typeof quote.quote_number === "string" ? quote.quote_number.trim() : "";
  const letter = typeof quote.quote_letter === "string" ? quote.quote_letter.trim().toUpperCase() : "";
  if (!number) return letter || null;
  if (!/^[A-Z]$/.test(letter)) return number;
  const upper = number.toUpperCase();
  if (upper.endsWith(letter) || upper.endsWith(`-${letter}`) || upper.endsWith(` ${letter}`)) return number;
  return `${number} ${letter}`;
}

function billableDesigns(lines: SalesQuoteLineItem[], designs: SalesQuoteDesign[]) {
  const projected = projectPersistedDesignSelections(designs, lines);
  const selectionAware = hasCompletePersistedDesignSelections(lines, designs);
  return {
    selectionAware,
    designs: selectionAware ? selectedQuoteTotalDesigns(projected) : projected,
  };
}

function customerOptions(design: NotedDesign) {
  return customerQuoteOptions(
    getQuoteDesignDetails(design, { audience: "customer" }).map((detail) => `${detail.label}: ${detail.value}`),
  );
}

function describedCustomerDesign(line: SalesQuoteLineItem, design: SalesQuoteDesign) {
  const label = design.variant || "A";
  const synthetic = {
    id: design.id,
    created_at: design.created_at || "",
    updated_at: design.created_at || "",
    line_item_id: design.line_item_id,
    label,
    sort_order: 0,
    product_id: mapLegacyProductId(design.product_type || line.product_type),
    program_id: null,
    fabric: design.fabric || design.material || design.shade_type || design.louver_size || null,
    details: {},
    surcharges: [],
    motorization: [],
    unit_price: money(design.unit_price),
    wholesale_unit_price: null,
    price_breakdown: legacyDesignBreakdown(line, design, label),
    price_status: "ok",
    priced_at: null,
    notes: null,
  } as CrmQuoteDesign;
  return describeDesign(synthetic);
}

function hasOnyxShutters(lines: SalesQuoteLineItem[], designs: SalesQuoteDesign[]) {
  return designs.some((design) => {
    const line = lines.find((item) => item.id === design.line_item_id);
    const supplier = design.supplier?.trim().toLowerCase();
    const productType = (design.product_type || line?.product_type || "").trim().toLowerCase();
    return supplier === "onyx" && productType === "shutters";
  });
}

function projectLine(
  line: SalesQuoteLineItem,
  designs: Array<SalesQuoteDesign & QuoteTotalDesign>,
  mode: "legacy" | "authoritative_v2",
): PublicQuoteLine {
  const quantity = Math.max(1, Math.floor(Number(line.quantity) || 1));
  const itemDesigns = designs
    .filter((design) => design.line_item_id === line.id)
    .sort((a, b) => String(a.variant || "").localeCompare(String(b.variant || "")));
  const itemTotal = calculateLineItemDesignTotal(line, itemDesigns, { mode });
  const width = measurementDecimal(line.width_whole, line.width_fraction);
  const height = measurementDecimal(line.height_whole, line.height_fraction);
  const designOptions: PublicQuoteDesignOption[] = itemDesigns.map((design) => {
    const described = describedCustomerDesign(line, design);
    const options = customerOptions(design);
    const optionTotal = itemDesigns.length === 1
      ? itemTotal
      : calculateLineItemDesignTotal(line, [design], { mode: "legacy" });
    const geometry = described.productName === "Shutters"
      ? shutterIllustrationGeometry(width, height, options)
      : undefined;
    return {
      id: design.id,
      label: design.variant || "A",
      productName: described.productName,
      styleName: described.styleName,
      options,
      valanceArtId: described.valanceArtId,
      frameProfileId: described.frameProfileId,
      ...(geometry ? { illustrationGeometry: geometry } : {}),
      unitPrice: money(design.unit_price),
      lineTotal: optionTotal,
      originalLineTotal: originalContractLineTotal(optionTotal, quantity, design.options_json),
      fixedCharges: calculateQuoteFixedCharges([line], [design], { mode: itemDesigns.length === 1 ? mode : "legacy" }),
      priceReady: true,
    };
  });
  const first = designOptions[0];
  return {
    id: line.id,
    lineItemId: line.id,
    room: line.room_name || "Window",
    productName: first?.productName || customerQuoteProductName(line.product_type),
    styleName: first?.styleName || "",
    options: first?.options || [],
    valanceArtId: first?.valanceArtId ?? null,
    frameProfileId: first?.frameProfileId ?? null,
    ...(first?.illustrationGeometry ? { illustrationGeometry: first.illustrationGeometry } : {}),
    designOptions,
    showDesignOptions: designOptions.length > 0,
    unitPrice: first?.unitPrice ?? 0,
    quantity,
    lineTotal: itemTotal,
    originalLineTotal: designOptions.reduce((sum, option) => sum + (option.originalLineTotal ?? option.lineTotal), 0),
    fixedCharges: designOptions.reduce((sum, option) => sum + (option.fixedCharges ?? 0), 0),
    discountPercent: 0,
    priceReady: true,
  };
}

/** Customer contract projection for one sales quote. Pure: no database and no writes. */
export function projectSalesQuoteContract(
  quote: Record<string, unknown>,
  lines: SalesQuoteLineItem[],
  designs: SalesQuoteDesign[],
): PublicQuote {
  const ordered = [...lines].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
  const billable = billableDesigns(ordered, designs);
  const mode = billable.selectionAware ? "authoritative_v2" : "legacy";
  const projectedLines = ordered.map((line) => projectLine(line, billable.designs, mode));
  const controls = parseQuoteAdminControls(quote);
  const subtotal = calculateQuoteDesignSubtotal(ordered, billable.designs, { mode });
  const fixedCharges = calculateQuoteFixedCharges(ordered, billable.designs, { mode });
  const totals = calculateQuoteTotalBreakdown(subtotal, controls, fixedCharges);
  const schedule = paymentSchedule(controls.paymentSchedule);
  const depositDue = schedule === IN_HOUSE_SCHEDULE
    ? (totals.total >= 0.03 ? scheduleAmounts(totals.total)[0] / 100 : 0)
    : round2(totals.total * (Number(controls.depositPercent) || 0) / 100);
  const fees = controls.showExtras
    ? controls.extraFees.filter((fee) => fee.amount).map((fee) => ({
      name: customerQuoteText(fee.name) || "Additional fee",
      amount: round2(fee.amount),
    }))
    : [];
  const adjustments: QuoteAdjustments = {
    paymentSchedule: schedule,
    discountPercent: controls.showDiscount ? controls.discountPercent : 0,
    discountFlat: 0,
    taxPercent: controls.showTax ? controls.taxPercent : 0,
    depositPercent: controls.depositPercent,
    totalOverride: null,
    balanceDueOverride: null,
    balanceAdjustmentNote: null,
    fees,
  };
  const letter = typeof quote.quote_letter === "string" ? quote.quote_letter.trim().toUpperCase() : "";
  const customerName = typeof quote.customer_name === "string" ? quote.customer_name.trim() : "";
  const textOrNull = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

  return {
    token: "",
    id: String(quote.id),
    quoteNumber: contractQuoteNumber(quote),
    ...( /^[A-Z]$/.test(letter) ? { quoteLabel: letter } : {}),
    customerName: customerName || "Valued customer",
    ...(getQuoteType(quote) === "commercial" ? { quoteType: "commercial" as const } : {}),
    customerAddress: textOrNull(quote.customer_address),
    customerPhone: textOrNull(quote.customer_phone),
    customerEmail: textOrNull(quote.customer_email),
    status: typeof quote.status === "string" && quote.status ? quote.status : "draft",
    signed: Boolean(quote.signed_at),
    superseded: false,
    signedAt: typeof quote.signed_at === "string" ? quote.signed_at : null,
    lines: projectedLines,
    subtotal: totals.subtotal,
    fees,
    discount: totals.discountAmount,
    tax: totals.taxAmount,
    sourceTotalAdjustment: 0,
    depositDue,
    balanceDue: round2(Math.max(totals.total - depositDue, 0)),
    payment: unavailableQuotePaymentState(),
    total: totals.total,
    allPriced: projectedLines.length > 0,
    hasOnyxShutters: hasOnyxShutters(ordered, billable.designs),
    wholeQuoteOffer: false,
    paymentSchedule: schedule,
    inHousePlan: null,
    adjustments,
    business: {
      name: brandIdentity.name,
      phone: brandIdentity.phone,
      website: brandIdentity.domain,
      email: brandIdentity.email,
    },
    versions: [],
  };
}

/** Read one sales quote and project the customer contract. Selects only. */
export async function loadSalesQuoteContractDocument(db: SalesQuoteReadDb, id: string): Promise<PublicQuote | null> {
  const quoteResult = await db.from("sales_quotes").select("*").eq("id", id).maybeSingle();
  failed(quoteResult.error);
  if (!quoteResult.data || typeof quoteResult.data !== "object" || Array.isArray(quoteResult.data)) return null;
  const quote = quoteResult.data as Record<string, unknown>;
  if (quote.id !== id) return null;

  const lineResult = await db.from("sales_quote_line_items").select("*").eq("quote_id", id).is("archived_at", null).order("sort_order");
  failed(lineResult.error);
  const lines = rows<SalesQuoteLineItem>(lineResult.data);
  const lineIds = lines.map((line) => line.id).filter((value) => typeof value === "string" && value.length > 0);
  let designs: SalesQuoteDesign[] = [];
  if (lineIds.length) {
    const designResult = await db.from("sales_quote_designs").select("*").in("line_item_id", lineIds);
    failed(designResult.error);
    designs = rows<SalesQuoteDesign>(designResult.data);
  }
  return projectSalesQuoteContract(quote, lines, designs);
}
