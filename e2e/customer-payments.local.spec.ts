import { test, expect } from '@playwright/test';

test.use({ channel: process.env.E2E_BROWSER_CHANNEL || 'chromium' });
const preview = '/e2e/fixtures/customer-payments.html';
test('requests deposit, balance, full or exact custom amounts through one reviewed channel', async ({ page }) => {
  await page.goto(preview);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
  await page.getByRole('button', { name: 'Send payment link to Alex Sample, 805-0412 · Camarillo', exact: true }).click();
  const choice = page.getByLabel('Payment requested', { exact: true });
  await expect(choice).toHaveValue('deposit');
  await expect(page.getByText('Amount on payment link').locator('..')).toContainText('$3,200.00');
  await choice.selectOption('balance');
  await expect(page.getByText('Amount on payment link').locator('..')).toContainText('$3,200.00');
  await choice.selectOption('full');
  await expect(page.getByText('Amount on payment link').locator('..')).toContainText('$6,400.00');
  await choice.selectOption('custom');
  const custom = page.getByLabel('Specific amount ($)', { exact: true });
  await custom.fill('6400.01'); await expect(page.getByRole('button', { name: 'Send text link', exact: true })).toBeDisabled();
  await custom.fill('0'); await expect(page.getByRole('button', { name: 'Send text link', exact: true })).toBeDisabled();
  await custom.fill('725.50');
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await expect(page.getByText('Subject: Your 805 Shutters payment link', { exact: false })).toContainText('$725.50');
  await page.getByRole('button', { name: 'Send email link', exact: true }).dblclick();
  await expect(page.getByRole('complementary', { name: 'Send payment link' }).getByRole('status')).toContainText('provider accepted the $725.50 payment link');
  const requests = await page.evaluate(() => (window as unknown as {paymentRequests: unknown[]}).paymentRequests);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ quoteId: 'q1', jobId: 'j1', requestKind: 'custom', paymentType: 'balance', customAmount: 725.5, expectedAmount: 725.5, channel: 'email', expectedRecipient: 'one@example.test' });
  await expect(choice).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Resend link', exact: true })).toBeEnabled();
});

test('keeps the same request key after uncertain acceptance and never silently switches channel', async ({ page }) => {
  await page.goto(`${preview}?send-error=1`);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
  await page.getByRole('button', { name: 'Send payment link to Jordan Example, 805-0398 · Ventura', exact: true }).click();
  await page.getByRole('button', { name: 'Send text link', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Provider acceptance unknown');
  await expect(page.getByRole('button', { name: 'Email', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Check send status', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Check send status', exact: true })).toBeEnabled();
  const requests = await page.evaluate(() => (window as unknown as {paymentRequests: unknown[]}).paymentRequests);
  expect(requests).toHaveLength(2); expect(requests[0]).toEqual(requests[1]);
});

test('filters, paid and unlinked jobs, missing phone and history remain usable', async ({ page }) => {
  await page.goto(preview);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
  await expect(page.getByText('Unsold Sample', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Payment status' }).selectOption('all');
  await expect(page.getByRole('button', { name: 'Send payment link to Unsold Sample, Draft quote', exact: true })).toBeDisabled();
  await expect(page.getByText('Sale not recorded', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send payment link to Morgan Preview, 805-0386 · Oxnard', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Send payment link to Unlinked Sample, Legacy order', exact: true })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Search customer payments' }).fill('0407');
  await page.getByRole('button', { name: 'Send payment link to Taylor Demo, 805-0407 · Thousand Oaks', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Text message', exact: true })).toBeDisabled();
  await page.getByLabel('Payment requested', { exact: true }).selectOption('full');
  await expect(page.getByText('Amount on payment link').locator('..')).toContainText('$4,400.00');
  await page.getByRole('button', { name: 'Payment History', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Transactions', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Customer Payments', exact: true }).click();
  await expect(page.getByLabel('Payment requested', { exact: true })).toHaveValue('full');
  await expect(page.locator('body')).not.toContainText('Application error');
});

for (const width of [1440, 1024, 390]) {
  test(`fits the approved payment panel at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1100 });
    await page.goto(preview);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
    await page.getByRole('button', { name: 'Send payment link to Alex Sample, 805-0412 · Camarillo', exact: true }).click();
    await page.getByLabel('Payment requested', { exact: true }).selectOption('custom');
    await page.getByLabel('Specific amount ($)', { exact: true }).fill('1000');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole('button', { name: 'Send text link', exact: true })).toBeEnabled();
    await page.screenshot({ path: `output/payment-hub-${width}.png`, fullPage: true });
  });
}


test('an accepted send unlocks customers and a reviewed resend uses a new request key', async ({ page }) => {
  await page.goto(preview);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
  await page.getByRole('button', { name: 'Send payment link to Alex Sample, 805-0412 · Camarillo', exact: true }).click();
  await page.getByRole('button', { name: 'Send text link', exact: true }).dblclick();
  const panel = page.getByRole('complementary', { name: 'Send payment link' });
  await expect(panel.getByRole('button', { name: 'Resend link', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Send payment link to Jordan Example, 805-0398 · Ventura', exact: true })).toBeEnabled();
  await panel.getByRole('button', { name: 'Resend link', exact: true }).click();
  await expect(page.getByLabel('Payment requested', { exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as {paymentRequests: unknown[]}).paymentRequests.length)).toBe(1);
  await page.getByRole('button', { name: 'Resend email link', exact: true }).dblclick();
  await expect(panel.getByRole('status')).toContainText('Email provider accepted');
  const requests = await page.evaluate(() => (window as unknown as {paymentRequests: {idempotencyKey: string; channel: string}[]}).paymentRequests);
  expect(requests).toHaveLength(2);
  expect(requests[1].idempotencyKey).not.toBe(requests[0].idempotencyKey);
  expect(requests[1].channel).toBe('email');
  await expect(panel.getByRole('region', { name: 'Recent link activity' }).getByRole('listitem')).toHaveCount(2);
});

test('persisted send activity offers a resend without sending on selection', async ({ page }) => {
  await page.goto(`${preview}?prior-send=1`);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
  await page.getByRole('button', { name: 'Resend payment link to Jordan Example, 805-0398 · Ventura', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Resend a payment link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resend email link', exact: true })).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Recent link activity' })).toContainText('Accepted for sending');
  expect(await page.evaluate(() => (window as unknown as {paymentRequests: unknown[]}).paymentRequests.length)).toBe(0);
});

test('resend refreshes the ledger and prevents another send once the customer pays', async ({ page }) => {
  await page.goto(`${preview}?paid-after-send=1`);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
  await page.getByRole('button', { name: 'Send payment link to Jordan Example, 805-0398 · Ventura', exact: true }).click();
  await page.getByRole('button', { name: 'Send text link', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resend link', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Outstanding', exact: true }).click();
  await expect(page.locator('article')).toHaveCount(3);
  await expect(page.locator('article').filter({ hasText: 'Jordan Example' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as {paymentRequests: unknown[]}).paymentRequests.length)).toBe(1);
});


test('resend keeps a reviewed custom amount and the last delivery channel', async ({ page }) => {
  await page.goto(preview);
  await page.getByRole('button', { name: 'All customers', exact: true }).click();
  await page.getByRole('button', { name: 'Send payment link to Alex Sample, 805-0412 · Camarillo', exact: true }).click();
  await page.getByLabel('Payment requested', { exact: true }).selectOption('custom');
  await page.getByLabel('Specific amount ($)', { exact: true }).fill('725.50');
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByRole('button', { name: 'Send email link', exact: true }).click();
  await page.getByRole('button', { name: 'Resend link', exact: true }).click();
  await expect(page.getByLabel('Payment requested', { exact: true })).toHaveValue('custom');
  await expect(page.getByLabel('Specific amount ($)', { exact: true })).toHaveValue('725.5');
  await expect(page.getByRole('button', { name: 'Resend email link', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as {paymentRequests: unknown[]}).paymentRequests.length)).toBe(1);
});


test('outstanding balances open by default and link history retains its original age', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto(`${preview}?prior-send=1`);
  await expect(page.getByRole('heading', { name: 'Outstanding payments' })).toBeVisible();
  const customers = page.locator('article');
  await expect(customers).toHaveCount(4);
  await expect(customers.first()).toContainText('Jordan Example');
  await expect(customers.first()).toContainText('12 days since first link');
  await expect(customers.first()).toContainText('First sent');
  await expect(customers.first()).toContainText('Last sent');
  await page.getByRole('button', { name: 'Review payment for Jordan Example, 805-0398 · Ventura', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Send payment link' });
  await expect(panel.getByRole('button', { name: 'Email', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Resend email link', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('Email provider accepted');
  await expect(customers.first()).toContainText('12 days since first link');
  await expect(customers.first()).toContainText('Last sent');
  await page.screenshot({ path: 'output/outstanding-payment-links.png', fullPage: true });
});

test('sold unpaid contracts appear without any payment-link history', async ({ page }) => {
  await page.goto(preview);
  await expect(page.locator('article')).toHaveCount(4);
  await expect(page.locator('article').filter({ hasText: 'Morgan Preview' })).toHaveCount(0);
  await expect(page.locator('article').filter({ hasText: 'Unsold Sample' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send payment link to Alex Sample, 805-0412 · Camarillo', exact: true })).toBeEnabled();
});

for (const historyError of [false, true]) {
  test(`keeps both Ruth contracts and archived debt visible with job status, history error: ${historyError}`, async ({ page }) => {
    await page.goto(`${preview}?ledger-regression=1${historyError ? '&history-error=1' : ''}`);
    const contracts = page.locator('article');
    await expect(contracts).toHaveCount(7);
    const first = contracts.filter({ hasText: '805-0413' });
    const second = contracts.filter({ hasText: '805-0258' });
    await expect(first).toContainText('Ruth Fuentes');
    await expect(first).toContainText('$560.00');
    await expect(first).toContainText('Job status: Ordered');
    await expect(second).toContainText('$1,140.00');
    await expect(second).toContainText('Job status: Balance Needed');
    await expect(contracts.filter({ hasText: 'Archived Sample' })).toContainText('$500.00');
    await expect(page.getByRole('button', { name: 'Send payment link to Archived Sample, Archived sale', exact: true })).toBeDisabled();
    await expect(page.getByText('1 sold contract has an unverified balance.', { exact: false })).toBeVisible();
    await expect(page.getByLabel('Outstanding payment overview')).toContainText('7');
    await expect(first).toContainText('20 days since sale');
    if (!historyError) {
      await expect(first).toContainText('No recent link send recorded');
      await first.getByRole('button', { name: 'Review payment for Ruth Fuentes, 805-0413' }).click();
      await expect(page.getByRole('button', { name: 'Send text link', exact: true })).toBeEnabled();
      await expect(page.getByRole('complementary', { name: 'Send payment link' })).toContainText('Job status: Ordered');
      await page.screenshot({ path: 'output/outstanding-ledger-regression.png', fullPage: true });
    }
    expect(await page.evaluate(() => (window as unknown as {paymentRequests: unknown[]}).paymentRequests.length)).toBe(0);
  });
}

test('shows the full ledger balance even when a smaller deposit link exists', async ({ page }) => {
  await page.goto(`${preview}?prior-send=1`);
  const alex = page.locator('article').filter({ hasText: 'Alex Sample' });
  await expect(alex).toContainText('$6,400.00');
  await expect(alex).not.toContainText('$3,200.00');
});
