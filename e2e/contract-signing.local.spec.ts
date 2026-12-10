import { expect, test } from "@playwright/test";
const url = "http://127.0.0.1:4288/e2e/fixtures/contract-signing.html";
for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1440, height: 650 }]) {
  test.describe(`${viewport.width}px customer signing`, () => {
    test.use({ viewport });
    test("requires consent, freezes pending form, suppresses double submit, confirms signature", async ({ page }) => {
      let calls = 0;
      let release!: () => void;
      await page.route("**/api/quote/*/accept", async route => {
        calls++; await new Promise<void>(resolve => { release = resolve; });
        expect(route.request().postDataJSON()).toMatchObject({ printedName: "Synthetic Customer", signature: "Synthetic Customer", acknowledgedTotal: 900 });
        await route.fulfill({ json: { ok: true, alreadySigned: false } });
      });
      await page.goto(url);
      await page.getByRole("button", { name: "Sign & approve" }).click();
      await expect(page.getByRole("alert")).toContainText("authorization");
      expect(calls).toBe(0);
      await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
      await page.getByRole("button", { name: "Sign & approve" }).dblclick();
      await expect.poll(() => calls).toBe(1);
      await expect(page.getByLabel("Full legal name")).toBeDisabled();
      await expect(page.getByRole("radio", { name: "Some", exact: true })).toBeDisabled();
      release();
      await expect(page.getByRole("heading", { name: "Your contract is signed." })).toBeVisible();
      await expect(page.getByRole("button", { name: "Sign & approve" })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `output/signing-audit/signed-${viewport.width}.png`, fullPage: true });
    });
    test("retains consent/name on failed connection, allows retry and confirms dropped successful response", async ({ page }) => {
      let posts = 0;
      await page.route("**/api/quote/*/accept", async route => {
        if (route.request().method() === "POST") { posts++; await route.abort("failed"); }
        else await route.fulfill({ json: posts > 1 ? { signed: true, signedAt: "2026-09-24T01:00:00Z" } : { signed: false, signedAt: null } });
      });
      await page.goto(url);
      await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
      await page.getByRole("button", { name: "Sign & approve" }).click();
      await expect(page.getByRole("alert")).toContainText("couldn't confirm");
      await expect(page.getByLabel("Full legal name")).toHaveValue("Synthetic Customer");
      await expect(page.getByRole("checkbox", { name: /reviewed my contract/ })).toBeChecked();
      await page.getByRole("button", { name: "Sign & approve" }).click();
      await expect(page.getByRole("heading", { name: "Your contract is signed." })).toBeVisible();
    });
    test("blocks unverified subset prices and discards a late response after choosing all", async ({ page }) => {
      let release!: () => void;
      let started = false;
      await page.route("**/api/quote/*/total", async route => {
        started = true; await new Promise<void>(resolve => { release = resolve; });
        await route.fulfill({ json: { subtotal:450,fees:0,discount:0,tax:0,total:450,depositDue:225,balanceDue:225,payment:{available:true,dueType:'deposit',amountDue:225,outstanding:450,depositPaid:0,paidTotal:0} } }).catch(() => {});
      });
      await page.goto(url);
      await page.getByRole("radio", { name: "Some", exact: true }).check();
      await page.getByRole("checkbox", { name: "Select item 1: Kitchen" }).check();
      await expect(page.getByRole("button", { name: "Sign & approve" })).toBeDisabled();
      await expect.poll(() => started).toBe(true);
      await page.getByRole("radio", { name: "All", exact: true }).check();
      release();
      await expect(page.getByRole("button", { name: "Sign & approve" })).toBeEnabled();
      await expect(page.getByText("$900.00", { exact: true }).last()).toBeVisible();
      await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
      await page.getByRole("radio", { name: "Some", exact: true }).check();
      await expect(page.getByText("Select at least one item below before signing.")).toBeVisible();
    });
    test("recovers failed total lookup and asks consent for the revised selection", async ({ page }) => {
      let lookups = 0;
      await page.route("**/api/quote/*/total", route => {
        lookups++;
        return route.fulfill(lookups === 1 ? { status: 503, json: { message: "unavailable" } } : {
          json: {subtotal:450,fees:0,discount:0,tax:0,total:450,depositDue:225,balanceDue:225,payment:{available:true,dueType:'deposit',amountDue:225,outstanding:450,depositPaid:0,paidTotal:0}},
        });
      });
      await page.goto(url);
      await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
      await page.getByRole("radio", { name: "Some", exact: true }).check();
      await page.getByRole("checkbox", { name: "Select item 1: Kitchen" }).check();
      await expect(page.getByRole("alert")).toContainText("verify the total");
      await expect(page.getByRole("button", { name: "Sign & approve" })).toBeDisabled();
      await page.getByRole("button", { name: "Try updating total again" }).click();
      await expect(page.getByRole("button", { name: "Sign & approve" })).toBeEnabled();
      await expect(page.getByRole("checkbox", { name: /reviewed my contract/ })).not.toBeChecked();
      await page.screenshot({ path: `output/signing-audit/selection-${viewport.width}.png`, fullPage: true });
    });

    test("preserves the original payment control and server signing prerequisite", async ({ page }) => {
      const requests: string[] = [];
      await page.route("**/api/quote/*/accept", route => {
        requests.push("signature");
        return route.fulfill({ json: { ok: true, alreadySigned: false } });
      });
      await page.route("**/api/quote/*/checkout", route => {
        requests.push("checkout");
        if (!requests.includes("signature")) return route.fulfill({ status: 409, json: { message: "Sign the contract before paying." } });
        expect(route.request().postDataJSON()).toEqual({ paymentType: "deposit" });
        return route.fulfill({ json: { url: "https://checkout.example.invalid/synthetic" } });
      });
      await page.route("https://checkout.example.invalid/synthetic", route => route.fulfill({ body: "Synthetic card checkout" }));
      await page.goto(url);
      await expect(page.getByText("Enter your full legal name, then type or draw your signature to approve the total shown on this contract.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Sign contract to pay by card" })).toHaveCount(0);
      await page.getByRole("button", { name: "Pay deposit with card" }).click();
      expect(requests).toEqual(["checkout"]);
      await expect(page.getByRole("alert")).toHaveText("Sign the contract before paying.");
      await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
      await page.getByRole("button", { name: "Sign & approve" }).click();
      const pay = page.getByRole("button", { name: "Pay deposit with card" });
      await expect(pay).toBeEnabled();
      await pay.click();
      await expect(page).toHaveURL("https://checkout.example.invalid/synthetic");
      expect(requests).toEqual(["checkout", "signature", "checkout"]);
    });

    test("shows checkout errors and supports retry without signing again", async ({ page }) => {
      let checkouts = 0;
      await page.route("**/api/quote/*/accept", route => route.fulfill({ json: { ok: true, alreadySigned: false } }));
      await page.route("**/api/quote/*/checkout", route => {
        checkouts++;
        return checkouts === 1
          ? route.fulfill({ status: 503, body: "Not JSON" })
          : route.abort("failed");
      });
      await page.goto(url);
      await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
      await page.getByRole("button", { name: "Sign & approve" }).click();
      const pay = page.getByRole("button", { name: "Pay deposit with card" });
      await pay.click();
      await expect(page.getByRole("alert")).toHaveText("Could not start secure checkout.");
      await pay.click();
      await expect(page.getByRole("alert")).toContainText("Check your connection and try again");
      await expect(pay).toBeEnabled();
      await expect(page.getByRole("button", { name: "Sign & approve" })).toHaveCount(0);
      expect(checkouts).toBe(2);
    });
  });
}


test.describe("Drawn signature feedback on a short phone screen", () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  test("keeps the missing consent message visible and accepts the same ink after consent", async ({ page }) => {
    let submissions = 0;
    await page.route("**/api/quote/*/accept", async route => {
      submissions++;
      expect(route.request().postDataJSON().signature).toMatch(/^data:image\/png;base64,/);
      await route.fulfill({ json: { ok: true, alreadySigned: false } });
    });
    await page.goto(url);
    const consent = page.getByRole("checkbox", { name: /reviewed my contract/ });
    await consent.check();
    await page.getByRole("radio", { name: "Draw signature" }).tap();
    await expect(consent).not.toBeChecked();
    await page.locator('canvas[aria-label="Draw your signature"]').tap();
    const sign = page.getByRole("button", { name: "Sign & approve" });
    await sign.evaluate(button => button.scrollIntoView({ block: "start" }));
    await sign.tap();
    const feedback = page.getByRole("alert");
    await expect(feedback).toContainText("authorization box");
    await expect(feedback).toBeInViewport({ ratio: 0.99 });
    expect(submissions).toBe(0);
    await consent.check();
    await page.getByRole("navigation", { name: "Contract actions" }).getByRole("button", { name: "Approve contract" }).tap();
    await expect(page.getByText("Your contract is signed.")).toBeVisible();
    expect(submissions).toBe(1);
  });
});

test("times out a stalled checkout and suppresses duplicate requests", async ({ page }) => {
  await page.clock.install();
  let checkouts = 0;
  let release!: () => void;
  await page.route("**/api/quote/*/accept", route => route.fulfill({ json: { ok: true, alreadySigned: false } }));
  await page.route("**/api/quote/*/checkout", async route => {
    checkouts++;
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ status: 503, json: { message: "Checkout unavailable. Please try again." } }).catch(() => {});
  });
  await page.goto(url);
  await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
  await page.getByRole("button", { name: "Sign & approve" }).click();
  await page.getByRole("button", { name: "Pay deposit with card" }).dblclick();
  await expect.poll(() => checkouts).toBe(1);
  await page.clock.fastForward(30_001);
  await expect(page.getByRole("alert")).toContainText("took too long");
  await expect(page.getByRole("button", { name: "Pay deposit with card" })).toBeEnabled();
  release();
});

test("accepts a mouse-drawn signature in a short desktop window", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 650 });
  await page.route("**/api/quote/*/accept", route => {
    expect(route.request().postDataJSON().signature).toMatch(/^data:image\/png;base64,/);
    return route.fulfill({ json: { ok: true, alreadySigned: false } });
  });
  await page.goto(url);
  await page.getByRole("radio", { name: "Draw signature" }).check();
  const canvas = page.getByLabel("Draw your signature", { exact: true });
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Signature canvas missing");
  await page.mouse.move(box.x + 25, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 70, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("checkbox", { name: /reviewed my contract/ }).check();
  await page.getByRole("button", { name: "Sign & approve" }).click();
  await expect(page.getByRole("button", { name: "Sign & approve" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pay deposit with card" })).toBeEnabled();
});
