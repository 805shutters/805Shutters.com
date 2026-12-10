import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { projectLine, expandPublicQuoteLine, type PublicQuote } from "@/lib/crm/public-quote";
import { calculateCustomerCharges } from "@/lib/quote/customer-charges";
import type { CrmQuoteLineItem } from "@/lib/crm/types";
import { DEFAULT_ADJUSTMENTS } from "@/lib/crm/quote-builder";
import { QuoteSelection } from "./QuoteSelection";
import { CustomerContractDocument } from "./CustomerContractDocument";
import { QuoteApplePayButton } from "./QuoteWalletButtons";

const quoteSelectionCss = readFileSync(new URL("./QuoteSelection.module.css", import.meta.url), "utf8");
const signQuoteSource = readFileSync(new URL("./SignQuote.tsx", import.meta.url), "utf8");
const walletButtonsSource = readFileSync(new URL("./QuoteWalletButtons.tsx", import.meta.url), "utf8");

function quoteWithLegacyDetails(signed = true): PublicQuote {
  return {
    token: "test-token",
    id: "quote-1",
    quoteNumber: "805-0109",
    customerName: "Test Customer",
    customerAddress: "123 Main St, Ventura, CA 93001",
    customerPhone: "805-555-1212",
    customerEmail: "test@example.com",
    status: "sent",
    signed,
    signedAt: null,
    lines: [
      {
        id: "line-1",
        lineItemId: "line-1",
        room: "Kitchen",
        productName: "Roller Shades",
        styleName: "",
        options: ["Fabric: Callie - Linen", "Lift System: Cordless"],
        designOptions: [
          {
            id: "design-1",
            label: "A",
            productName: "Roller Shades",
            styleName: "Callie",
            options: [
              "Fabric: Callie - Linen",
              "Lift System: Cordless",
              "Mount Type: Inside Mount",
              "Valance: Cassette",
            ],
            unitPrice: 509.4,
            lineTotal: 509.4,
            priceReady: true,
          },
        ],
        showDesignOptions: true,
        unitPrice: 509.4,
        quantity: 1,
        lineTotal: 509.4,
        discountPercent: 0,
        priceReady: true,
      },
    ],
    subtotal: 509.4,
    fees: [],
    discount: 0,
    tax: 0,
    sourceTotalAdjustment: 0,
    depositDue: 254.7,
    balanceDue: 254.7,
    payment: {
      available: true,
      dueType: "deposit",
      amountDue: 254.7,
      outstanding: 509.4,
      depositPaid: 0,
      paidTotal: 0,
    },
    total: 509.4,
    allPriced: true,
    hasOnyxShutters: false,
    adjustments: DEFAULT_ADJUSTMENTS,
    business: {
      name: "805 Shutters",
      phone: "805-806-9344",
      website: "https://www.805shutters.com",
      email: "805@805shutters.com",
    },
    versions: [],
  };
}

describe("QuoteSelection", () => {
  it("includes saved installation and shipping in totals without extra contract labels", () => {
    const charges = calculateCustomerCharges({ product: "roller", physicalUnitsPerWindow: 1, quantity: 3 })!;
    const savedLine = JSON.parse(JSON.stringify({
      id: "fees-line", room: "Kitchen", quantity: 3, discount_percent: 0, selected_design_id: "fees-design",
      designs: [{ id: "fees-design", label: "A", product_id: "roller", program_id: "roller_cordless_fabric_price_group_1_pg1",
        details: {}, surcharges: [], motorization: [], unit_price: 139, price_status: "ok",
        price_breakdown: { customerCharges: charges, onceTotal: 0 } }],
    })) as CrmQuoteLineItem;
    const quote = { ...quoteWithLegacyDetails(false), lines: expandPublicQuoteLine(projectLine(savedLine, false)),
      adjustments: { ...DEFAULT_ADJUSTMENTS, discountPercent: 10 }, subtotal: 417, discount: 30, total: 387,
      depositDue: 193.5, balanceDue: 193.5 };
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, { quote, previewOnly: true }));
    expect(html).not.toContain(">Installation</span>");
    expect(html).not.toContain(">Shipping</span>");
    expect(html).toContain("$387.00");
    expect(html).not.toContain("$375.30");
    expect(html).toContain("@media print");
  });
  const paymentOptions = {
    zelleDestination: "805-806-9344",
  };
  const walletConfig = {
    applicationId: "sq0idp-test",
    locationId: "LOCATION1",
    sdkUrl: "https://web.squarecdn.com/v1/square.js",
  };

  it("retains a superseded native proposal without signature or payment actions", () => {
    const quote = { ...quoteWithLegacyDetails(false), superseded: true };
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, { quote, paymentOptions, walletConfig }));
    expect(html).toContain("Pending Quote");
    expect(html).toContain("$509.40");
    expect(html).not.toContain('id="sign-contract"');
    expect(html).not.toContain("Pay deposit with card");
    expect(html).not.toContain("Copy Zelle phone number");
  });

  it.each([false, true])("keeps contract payments and details without Venmo (signed=%s)", (signed) => {
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, {
      quote: quoteWithLegacyDetails(signed),
      paymentOptions,
      walletConfig,
    }));
    expect(html).not.toMatch(/venmo|ken-hill|venmoQr|Scan with your phone/i);
    expect(html).toContain("Copy Zelle phone number 805-806-9344");
    expect(html).toContain(signed ? "Pay deposit with card" : "Sign contract to pay by card");
    expect(html).not.toMatch(/wisetack|Two Financing Options|Option [12] (?:&middot;|·)/i);
    expect(html).toContain("805 In-House Plan");
    expect(html).not.toContain("Pay deposit with Google Pay");
    expect(html).toContain("$254.70");
    expect(html).toContain("$509.40");
    expect(html).toContain("Roller Shades");
  });

  it("renders saved legacy product specifications on the customer contract", () => {
    const html = renderToStaticMarkup(createElement(QuoteSelection, { quote: quoteWithLegacyDetails() }));

    expect(html).toContain("Roller Shades");
    expect(html).toContain("Callie");
    expect(html).toContain("Fabric");
    expect(html).toContain("Callie - Linen");
    expect(html).toContain("Control type");
    expect(html).toContain("Cordless");
    expect(html).not.toContain("(Inside Mount)");
    const construction = html.match(/<section[^>]*aria-label="Construction &amp; fit"[\s\S]*?<\/section>/)?.[0];
    expect(construction).toContain("Inside Mount");
    expect(html).toContain("Inside Mount");
    expect(html).toContain("Valance");
    expect(html).toContain("Cassette");
    const roomIndex = html.indexOf("Kitchen");
    const linePriceIndex = html.indexOf("$509.40", roomIndex);
    expect(roomIndex).toBeGreaterThan(-1);
    const artworkIndex = html.indexOf('data-contract-illustration="c-v1"', roomIndex);
    expect(artworkIndex).toBeGreaterThan(roomIndex);
    expect(html).toContain("$509.40");
    expect(html).toContain('data-contract-layout="grouped"');
    expect(html).not.toContain('48&quot; W');
  });

  it("shows the customer's full contact information on the contract line with dot separators", () => {
    const html = renderToStaticMarkup(createElement(QuoteSelection, { quote: quoteWithLegacyDetails() }));
    const contractLine = html.slice(html.indexOf(">Contract</h2>"), html.indexOf("data-contract-print-pages"));

    expect(contractLine).toContain('aria-label="Customer information"');
    expect(contractLine).not.toContain(">Customer Information<");
    expect(contractLine).not.toContain("Full name");
    expect(contractLine).toContain("Test Customer");
    expect(contractLine).toContain("123 Main St, Ventura, CA 93001");
    expect(contractLine).toContain("(805) 555-1212");
    expect(contractLine).toContain("test@example.com");
    expect(contractLine.match(/·/g)).toHaveLength(4);
  });

  it("omits the email field when the customer did not provide one", () => {
    const quote = quoteWithLegacyDetails();
    quote.customerEmail = null;
    const html = renderToStaticMarkup(createElement(QuoteSelection, { quote }));
    const contractLine = html.slice(html.indexOf(">Contract</h2>"), html.indexOf("data-contract-print-pages"));

    expect(html).not.toContain("test@example.com");
    expect(contractLine.match(/·/g)).toHaveLength(3);
  });

  it("puts contract details before the full signing and deposit forms", () => {
    const html = renderToStaticMarkup(createElement(QuoteSelection, {
      quote: quoteWithLegacyDetails(false),
      paymentOptions,
    }));
    expect(html.match(/>Sign the contract<\/strong>/g)).toHaveLength(1);
    expect(html.match(/>Sign &amp; approve<\/button>/g)).toHaveLength(1);
    expect(html).toContain("Sign contract here");
    expect(html).toContain("I have reviewed my contract and agreed to the details and terms.");
    expect(html).not.toContain("I authorize 805 Shutters to proceed");
    expect(html).not.toContain("Next steps");
    expect(html).not.toContain("Finish your order");
    expect(html.indexOf("Kitchen")).toBeLessThan(html.indexOf('id="sign-contract"'));
    expect(html.indexOf("$509.40")).toBeLessThan(html.indexOf('id="sign-contract"'));
    expect(html).toContain("Make a deposit");
  });

  it("provides a thin fixed mobile action bar that links to the full forms", () => {
    const html = renderToStaticMarkup(createElement(QuoteSelection, {
      quote: quoteWithLegacyDetails(false),
      paymentOptions,
    }));

    expect(html).toContain('aria-label="Contract actions"');
    expect(html).toContain('href="#sign-contract"');
    expect(html).toContain('href="#payment"');
    expect(html).toContain("Sign contract here");
    expect(html).toContain("Pay deposit here");
    expect(quoteSelectionCss).toMatch(/\.mobileActionBar\s*{\s*display:\s*none;/);
    expect(quoteSelectionCss).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.mobileActionBar\s*{[^}]*position:\s*fixed;[^}]*bottom:[^;]+;[^}]*z-index:\s*1210;/s);
    expect(quoteSelectionCss).toMatch(/\.contractLayoutWithMobileActions\s*{[^}]*padding-bottom:\s*calc\(64px \+ env\(safe-area-inset-bottom\)\);/s);
  });

  it("keeps a signed customer on the contract and emphasizes the deposit as the next step", () => {
    const quote = quoteWithLegacyDetails(true);
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, { quote, paymentOptions }));

    expect(html).toContain("Contract Signed");
    expect(html).toContain('role="status"');
    expect(html).toContain('data-payment-ready="true"');
    expect(html).toContain("Pay deposit here");
    expect(html).not.toContain("Sign &amp; approve");
    expect(html).not.toContain("This contract has been approved and signed.");
    expect(quoteSelectionCss).toMatch(/\.signedBadge\s*{[^}]*border:\s*2px solid #aeb3b8;/s);
    expect(quoteSelectionCss).toMatch(/\.actionSectionPaymentReady\s*{[^}]*border:\s*2px solid #aeb3b8;/s);
    expect(signQuoteSource).toContain("onSigned?.();");
    expect(signQuoteSource).toContain("Continue below to make your deposit.");
    expect(signQuoteSource).not.toMatch(/window\.location|location\.href|router\.(?:push|replace)/);
  });

  it("keeps the desktop action panel fixed over the full-width contract", () => {
    expect(quoteSelectionCss).toMatch(/\.contractLayout\s*{\s*display:\s*block;/);
    expect(quoteSelectionCss).toMatch(/\.actionPanel\s*{[^}]*position:\s*fixed;[^}]*top:\s*16px;[^}]*right:\s*16px;/s);
    expect(quoteSelectionCss).toMatch(/\.actionPanel\s*{[^}]*z-index:\s*30;/s);
    expect(quoteSelectionCss).toContain("@media (max-width: 1100px)");
  });

  it("reserves a desktop rail so the pinned action panel cannot cover the quote", () => {
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, {
      quote: quoteWithLegacyDetails(false),
      paymentOptions,
    }));

    expect(html).toContain("customer-contract-main-content--with-actions");
    expect(html).toContain("@media screen and (min-width: 1101px)");
    expect(html).toContain("padding-right: 362px");
    expect(html).toContain("max-width:none");
  });

  it("uses a responsive four-column grid for product details", () => {
    expect(quoteSelectionCss).toMatch(/\.productConfiguration\s*{[^}]*container:\s*product-details\s*\/\s*inline-size;/s);
    expect(quoteSelectionCss).toMatch(/\.productDetails\s*{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\);/s);
    expect(quoteSelectionCss).toContain("@container product-details (max-width: 839px)");
    expect(quoteSelectionCss).toContain("@container product-details (max-width: 599px)");
    expect(quoteSelectionCss).toContain("@container product-details (max-width: 279px)");
  });

  it("shows separate card, official Google Pay, and Zelle paths before Apple Pay availability is confirmed", () => {
    const html = renderToStaticMarkup(createElement(QuoteSelection, {
      quote: quoteWithLegacyDetails(false),
      paymentOptions,
      walletConfig,
    }));

    expect(html).toContain("Deposit due");
    expect(html).toContain("$254.70");
    expect(html).toContain("Sign contract to pay by card");
    expect(html).not.toContain("card or Google Pay");
    expect(html).not.toContain("Pay deposit with Apple Pay");
    expect(html).not.toContain("Buy with");
    expect(html).not.toContain("Pay deposit with Google Pay");
    expect(html).not.toContain("quote-google-pay-");
    expect(quoteSelectionCss).toContain("-webkit-appearance: -apple-pay-button");
    expect(quoteSelectionCss).toContain("-apple-pay-button-type: buy");
    expect(quoteSelectionCss).not.toMatch(/\.applePayButton\s*{[^}]*appearance:\s*none;/s);
    expect(walletButtonsSource).toContain("applePayButtonText");
    expect(walletButtonsSource).toContain("applePayButtonLogo");
    expect(quoteSelectionCss).toMatch(/\.walletButtons\[data-layout="single"\]\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s);
    expect(walletButtonsSource).toContain('buttonSizeMode: "fill"');
    expect(walletButtonsSource).toContain('data-layout={available.apple && available.google ? "split" : "single"}');
    expect(html).not.toMatch(/venmo|ken-hill|Scan with your phone/i);
    expect(html).toContain("805-806-9344");
    expect(html).toContain("Copy Zelle phone number 805-806-9344");
    expect(html.match(/Tap to copy/g)).toHaveLength(1);
  });

  it("does not render an Apple Pay button or fallback label when Square reports it unavailable", () => {
    const html = renderToStaticMarkup(createElement(QuoteApplePayButton, {
      available: false,
      paymentType: "deposit",
      disabled: false,
      onClick: () => undefined,
    }));

    expect(html).toBe("");
    expect(html).not.toContain("Apple Pay");
    expect(html).not.toContain("Buy with");
  });

  it("renders the accessible Apple Pay control after Square confirms availability", () => {
    const html = renderToStaticMarkup(createElement(QuoteApplePayButton, {
      available: true,
      paymentType: "deposit",
      disabled: false,
      onClick: () => undefined,
    }));

    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Pay deposit with Apple Pay"');
    expect(html).toContain("Buy with");
    expect(html).toContain("Apple Pay");
  });

  it("gates Apple Pay rendering on Square initialization without changing direct tokenization", () => {
    const squareConfirmation = walletButtonsSource.indexOf("const apple = await payments.applePay(paymentRequest);");
    const appleAvailable = walletButtonsSource.indexOf("setAvailable((current) => ({ ...current, apple: true }));");
    const directTokenization = walletButtonsSource.indexOf("const tokenPromise = method.tokenize();");
    const awaitedToken = walletButtonsSource.indexOf("const tokenResult = await tokenPromise;");

    expect(squareConfirmation).toBeGreaterThan(-1);
    expect(appleAvailable).toBeGreaterThan(squareConfirmation);
    expect(walletButtonsSource).not.toContain("hidden={!available.apple}");
    expect(directTokenization).toBeGreaterThan(-1);
    expect(awaitedToken).toBeGreaterThan(directTokenization);
  });

  it("switches the side panel to the authoritative balance after the deposit is paid", () => {
    const quote = quoteWithLegacyDetails(true);
    quote.payment = {
      available: true,
      dueType: "balance",
      amountDue: 254.7,
      outstanding: 254.7,
      depositPaid: 254.7,
      paidTotal: 254.7,
    };
    const html = renderToStaticMarkup(createElement(QuoteSelection, { quote, paymentOptions }));

    expect(html).toContain("Balance due");
    expect(html).toContain("Deposit paid");
    expect(html).toContain("Pay balance with card");
    expect(html).not.toContain("Pay deposit with card");
    expect(html).not.toContain('data-payment-ready="true"');
  });

  it("renders the complete customer document without action controls in an internal preview", () => {
    const html = renderToStaticMarkup(createElement(QuoteSelection, {
      quote: quoteWithLegacyDetails(false),
      previewOnly: true,
      paymentOptions,
    }));

    expect(html).toContain("Contract");
    expect(html).toContain("Roller Shades");
    expect(html).not.toContain("Purchase:");
    expect(html).not.toContain("Sign &amp; approve");
    expect(html).not.toContain("Pay deposit with card");
    expect(html).not.toContain("Make a payment");
  });

  it("isolates the contract from website chrome when printing", () => {
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, {
      quote: quoteWithLegacyDetails(true),
    }));

    expect(html).toContain("customer-contract-print-root");
    expect(html).toContain("805-shutters-logo-header.png");
    expect(html).toContain("customer-contract-screen-brand");
    expect(html).toContain(".customer-contract-print-only { display: none !important; }");
    expect(html).toContain("class=\"customer-contract-print-only customer-contract-print-introduction\"");
    expect(html).toContain("body * { visibility: hidden !important; }");
    expect(html).toContain(".site-header-shell,");
    expect(html).toContain(".site-footer { display: none !important; }");
    expect(html).toContain(".no-print { display: none !important; }");
    expect(html).toContain("body:has(.customer-contract-print-root) .mobile-action-bar,");
    expect(html).toContain("body:has(.customer-contract-print-root) .assistant-widget { display: none !important; }");
  });
});


describe("contract artwork follows each saved option", () => {
  it("keeps left/right illustrations with their own design and preserves written prices", () => {
    const quote = quoteWithLegacyDetails(false);
    const first = quote.lines[0].designOptions[0];
    quote.lines[0].designOptions = [
      { ...first, id: "left", label: "A", options: ["Lift System: Continuous Cord Loop", "Control Side: Left"] },
      { ...first, id: "right", label: "B", options: ["Lift System: Continuous Cord Loop", "Control Side: Right"] },
    ];
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, { quote, previewOnly: true }));
    expect(html).toContain("roller-open-roll-loop-left.webp");
    expect(html).toContain("roller-open-roll-loop-right.webp");
    expect(html).toContain("$509.40");
    expect(html).not.toContain("Control Side");
    expect(html).not.toContain("remote.webp");
    expect(html).not.toContain("portfolio-enhanced");
  });

  it("uses the selected line configuration when alternatives are hidden", () => {
    const quote = quoteWithLegacyDetails(false);
    quote.lines[0].showDesignOptions = false;
    quote.lines[0].options = ["Lift System: Motorized"];
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, { quote, previewOnly: true }));
    expect(html).toContain("remote.webp");
    expect(html).toContain("Motorized shade handheld control");
    expect(html).not.toContain("rotate(");
  });
});
describe("customer contract line savings", () => {
  it.each([5, 10, 20, 12.5])("shows all three amounts for a %s percent quote discount", percent => {
    const quote = quoteWithLegacyDetails();
    quote.lines[0].lineTotal = 1000;
    quote.lines[0].designOptions[0].lineTotal = 1000;
    quote.subtotal = 1000;
    quote.discount = 1000 * percent / 100;
    quote.adjustments = { ...DEFAULT_ADJUSTMENTS, discountPercent: percent };
    const html = renderToStaticMarkup(createElement(QuoteSelection, { quote, previewOnly: true }));
    for (const text of ["Original price", "$1,000.00", "Discounted price", "You saved", `$${quote.discount.toFixed(2)}`]) expect(html).toContain(text);
    expect(html).toContain(`$${(1000 - quote.discount).toFixed(2)}`);
  });
  it("shows saved per-product savings even without a quote-wide discount", () => {
    const quote = quoteWithLegacyDetails();
    quote.lines[0].lineTotal = 900;
    quote.lines[0].originalLineTotal = 1000;
    const html = renderToStaticMarkup(createElement(QuoteSelection, { quote, previewOnly: true }));
    expect(html).toContain("$1,000.00");
    expect(html).toContain("$900.00");
    expect(html).toContain("$100.00");
  });
  it("keeps cent allocations distinct when quantities reuse the same configuration ids", () => {
    const quote = quoteWithLegacyDetails();
    const line = quote.lines[0];
    line.lineTotal = 20;
    line.designOptions = ["a", "b"].map(id => ({ ...line.designOptions[0], id, lineTotal: 10 }));
    quote.lines = [{ ...line, id: "line-1#1" }, { ...line, id: "line-1#2" }];
    quote.subtotal = 40;
    quote.discount = 0.01;
    const html = renderToStaticMarkup(createElement(QuoteSelection, { quote, previewOnly: true }));
    expect(html.match(/data-line-savings="true"/g)).toHaveLength(1);
    expect(html).toContain("$9.99");
    expect(html).toContain("You saved $0.01");
  });
});

it("summarizes item savings and the quote discount at the bottom without changing the total", () => {
  const quote = quoteWithLegacyDetails();
  quote.lines[0].originalLineTotal = 600;
  quote.discount = 50.94;
  quote.total = 458.46;
  const html = renderToStaticMarkup(createElement(QuoteSelection, { quote, previewOnly: true }));
  expect(html).toContain('data-total-savings="true"');
  expect(html).toContain("Total You Save");
  expect(html).toContain("$141.54");
  expect(html).toContain("$458.46");
});
it("hides the combined savings row when no discounts apply", () => {
  expect(renderToStaticMarkup(createElement(QuoteSelection, { quote: quoteWithLegacyDetails(), previewOnly: true }))).not.toContain("Total You Save");
});


it("renders a commercial bid and source-priced schedule only for commercial quotes", () => {
  const commercial = { ...quoteWithLegacyDetails(), quoteType: "commercial" as const };
  const html = renderToStaticMarkup(createElement(CustomerContractDocument, { quote: commercial }));
  expect(html).toContain("Commercial bid proposal");
  expect(html).toContain("Commercial item schedule");
  expect(html).toContain("Kitchen");
  expect(html).toContain("$509.40");
  expect(html).not.toContain("Your Contract");
  const residential = renderToStaticMarkup(createElement(CustomerContractDocument, { quote: quoteWithLegacyDetails() }));
  expect(residential).toContain("Your Contract");
  expect(residential).not.toContain("Commercial item schedule");
});
