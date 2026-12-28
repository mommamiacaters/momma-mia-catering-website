/**
 * PayPal SANDBOX end-to-end checkout (guest card). Creates a REAL row in the
 * live production DB (play money only), so it is skipped unless opted in:
 *
 *   cd apps/web && PAYPAL_SANDBOX_E2E=1 npx playwright test e2e/paypal-sandbox-checkout.spec.ts
 *
 * Requires apps/web/.env with VITE_PAYPAL_ENV=sandbox, a sandbox
 * VITE_PAYPAL_CLIENT_ID and VITE_PAYPAL_SANDBOX_KEY (local dev server only).
 * Uses a PayPal sandbox test card; never log into a PayPal account.
 * A COMPLETED sandbox payment is archived, labelled [SANDBOX] and never emailed
 * (migration 20261113000300). An abandoned/rejected attempt leaves an unpaid
 * `awaiting_payment` row — archive those by the test email afterwards.
 *
 * Verified PASSING 2026-11-15 (order paid, archived, labelled, no emails) with a
 * card from developer.paypal.com/credit-card-number-generator (US Visa) and US
 * billing — the guest form rejects PayPal's static test numbers:
 *
 *   PAYPAL_SANDBOX_E2E=1 PAYPAL_SANDBOX_BILLING=US \
 *   PAYPAL_SANDBOX_CARD=<generated> PAYPAL_SANDBOX_EXPIRY=<MM/YY> PAYPAL_SANDBOX_CVV=<cvc> \
 *   npx playwright test e2e/paypal-sandbox-checkout.spec.ts
 *
 * PAYPAL_SANDBOX_DEBUG=1 logs the form fields and screenshots after Pay.
 */
import { test, expect, type Page, type FrameLocator } from "@playwright/test";

// Unique per run: create_order allows 5 orders per email per hour (flood guard).
const EMAIL = process.env.PAYPAL_SANDBOX_EMAIL ?? `kitdaniellim+mm-sandbox-${Date.now()}@gmail.com`;
const CARD = process.env.PAYPAL_SANDBOX_CARD ?? "4012000077777777"; // Visa from PayPal card-testing docs (4032039317984658 is rejected for guest checkout)
const EXPIRY = process.env.PAYPAL_SANDBOX_EXPIRY ?? "12/30"; // the guest form takes MM/YY
const CVV = process.env.PAYPAL_SANDBOX_CVV ?? "123";
// Billing must match the test card's issuing country. The generator at
// developer.paypal.com/credit-card-number-generator issues US cards (no PH option).
const US = (process.env.PAYPAL_SANDBOX_BILLING ?? "").toUpperCase() === "US";
const BILLING = US
  ? { country: "US", line1: "1 Test Way", city: "San Jose", state: "CA", postal: "95131", phone: "4085550100" }
  : { country: "PH", line1: "TEST 1 Rizal St", city: "Makati", state: "Metro Manila", postal: "1200", phone: "09170000000" };

function isoDaysAhead(n: number): string {
  // Asia/Manila calendar date, n days from now.
  const d = new Date(Date.now() + n * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);
}

/** Masked input: ignores fill(); it needs real keystrokes (digits only). Idempotent. */
async function fillExpiry(scope: Page | FrameLocator): Promise<void> {
  const exp = scope.locator("#cardExpiry, input[autocomplete='cc-exp'], input[name='expiry']").first();
  const digits = EXPIRY.replace(/\D/g, "");
  if ((await exp.inputValue().catch(() => "")).replace(/\D/g, "") === digits) return;
  await exp.click();
  await exp.press("ControlOrMeta+a");
  await exp.press("Backspace");
  await exp.pressSequentially(digits, { delay: 80 });
}

async function fillCard(scope: Page | FrameLocator): Promise<void> {
  const fill = async (sel: string, v: string) => {
    const el = scope.locator(sel).first();
    if (!(await el.isVisible().catch(() => false))) return;
    const tag = await el.evaluate((n) => n.tagName);
    if (tag === "SELECT") {
      // Billing state/province is a dropdown: pick the first real option.
      const opts = await el.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
      if (opts.length) await el.selectOption(opts.includes(v) ? v : opts[0]);
    } else await el.fill(v);
  };
  // Country first: changing it re-renders the address fields.
  await fill("#billingCountry, select[name='billingCountry'], select[name='country']", BILLING.country);
  await scope.locator("#cardNumber, input[name='cardnumber'], input[autocomplete='cc-number']").first().fill(CARD);
  await fill("#full-name, input[name='name']", "Sandbox Test");
  await fillExpiry(scope);
  await scope.locator("#cardCvv, input[autocomplete='cc-csc'], input[name='cvv']").first().fill(CVV);
  await fill("#firstName, input[name='firstName']", "Sandbox");
  await fill("#lastName, input[name='lastName']", "Test");
  await fill("#billingLine1, input[name='billingLine1']", BILLING.line1);
  await fill("#billingCity, input[name='billingCity']", BILLING.city);
  await fill("#billingState, input[name='billingState']", BILLING.state);
  await fill("#billingPostalCode, input[name='billingPostalCode']", BILLING.postal);
  await fill("#phone, input[name='phone']", BILLING.phone);
  await fill("#email, input[name='email']", EMAIL);
}

test.describe("PayPal sandbox checkout", () => {
  test.skip(!process.env.PAYPAL_SANDBOX_E2E, "Set PAYPAL_SANDBOX_E2E=1 to create a real sandbox-paid order");
  test.setTimeout(180_000);

  test("guest card payment completes and shows an order ref", async ({ page, context }, testInfo) => {
    // Cheapest cart: Party Trays, 5 x 1-dish box (minimum 5).
    await page.goto("/services/party-trays");
    await page.getByRole("button", { name: /Select This Plan/i }).first().click();
    await page.locator("button", { hasText: /^Add$/ }).first().click(); // adds the dish to all 5 boxes
    await page.locator("button", { hasText: /^Your Order/ }).first().click();
    await page.getByRole("button", { name: /Proceed to Checkout/ }).click();
    await page.waitForURL(/checkout/);

    // Delivery step
    await page.locator("input[name=firstName]").fill("Sandbox");
    await page.locator("input[name=lastName]").fill("Test");
    await page.locator("[name=email]").fill(EMAIL);
    await page.locator("[name=phone]").fill("09170000000");
    await page.locator("[name=deliveryDate]").fill(isoDaysAhead(7));
    await page.locator("[name=deliveryTime]").fill("12:00");
    await page.locator("[name=deliveryAddress]").fill("TEST ORDER - do not fulfil");
    await page.locator("[name=specialRequests]").fill("SANDBOX TEST - do not fulfil");
    await page.getByRole("button", { name: /Continue to Payment/ }).click();

    // Payment step -> PayPal
    await page.locator("[role=radiogroup] >> text=PayPal or card").click();
    const ppFrame = page.frameLocator("iframe[title*='PayPal' i], iframe[name^='__zoid__paypal_buttons']").first();
    const cardBtn = ppFrame.locator("[data-funding-source='card']").first();
    await expect(cardBtn).toBeVisible({ timeout: 60_000 });

    // The SDK button occasionally swallows the first click while it hydrates:
    // retry (createOrder reuses the pending order, so this can't double-create).
    let popup: Page | null = null;
    for (let i = 0; i < 4 && !popup; i++) {
      await page.waitForTimeout(1500);
      const popupPromise = page.waitForEvent("popup", { timeout: 20_000 }).catch(() => null);
      await cardBtn.click();
      popup = await popupPromise;
    }

    if (popup) {
      await popup.waitForLoadState("domcontentloaded");
      await expect(popup.locator("#cardNumber, input[autocomplete='cc-number']").first()).toBeVisible({ timeout: 90_000 });
      if (process.env.PAYPAL_SANDBOX_DEBUG) console.log("INPUTS", JSON.stringify(await popup.locator("input, select").evaluateAll((els) => els.map((e) => [e.tagName, e.id, (e as HTMLInputElement).name, e.getAttribute("autocomplete"), e.getAttribute("type"), (e as HTMLElement).offsetParent !== null]))));
      // Before the card details: both re-render the form and would wipe them.
      // Close the cookie banner without accepting, and pay in PHP (the order's currency).
      const closeCookies = popup.getByRole("button", { name: /^Close$/ }).first();
      if (await closeCookies.isVisible().catch(() => false)) await closeCookies.click();
      await fillCard(popup);
      const php = popup.locator("label:has-text('PHP'), input[value='PHP']").first();
      if (await php.isVisible().catch(() => false)) await php.click().catch(() => undefined);
      await fillExpiry(popup);
      // Guest form insists on an answer to "create a PayPal account?" — decline.
      // Guest radio (#onboardOptionGuest). Never create a PayPal account.
      const guest = popup.locator("#onboardOptionGuest");
      if (await guest.count()) {
        await guest.check({ force: true }).catch(async () => {
          await popup.locator("label[for='onboardOptionGuest']").click().catch(() => undefined);
        });
        await expect(guest).toBeChecked({ timeout: 5_000 });
      }
      await popup.screenshot({ path: testInfo.outputPath("paypal-card-form.png"), fullPage: true });
      // Newer guest form: "Pay now as guest" sits under "Create Account & Pay Now".
      const asGuest = popup.getByText(/^Pay now as guest$/i).first();
      const payBtn = (await asGuest.isVisible().catch(() => false))
        ? asGuest
        : popup.locator("button:has-text('Pay Now'), button:has-text('Pay'), button[type=submit]").first();
      if (process.env.PAYPAL_SANDBOX_DEBUG) console.log("PAY_BUTTON", await payBtn.innerText().catch(() => "?"));
      await expect(payBtn).not.toContainText(/Create Account/i, { timeout: 5_000 });
      await payBtn.click();
      if (process.env.PAYPAL_SANDBOX_DEBUG) {
        await popup.waitForTimeout(6000).catch(() => undefined);
        await popup.screenshot({ path: testInfo.outputPath("after-pay.png"), fullPage: true }).catch(() => undefined);
      }
    } else {
      // Inline card form (iframe) variant.
      const inline = page.frameLocator("iframe[name*='card' i], iframe[title*='card' i]").first();
      await fillCard(inline);
      await inline.locator("button[type=submit], button:has-text('Pay')").first().click();
    }
    void context;

    await expect(page.getByRole("heading", { name: /Thank you for your order/i })).toBeVisible({ timeout: 120_000 });
    const ref = (await page.getByText("Order reference", { exact: true }).locator("xpath=following-sibling::p").textContent())?.trim() ?? "";
    console.log(`ORDER_REF=${ref} EMAIL=${EMAIL} URL=${page.url()}`);
    await testInfo.attach("order-ref", { body: `${ref}\n${page.url()}`, contentType: "text/plain" });
    await page.screenshot({ path: testInfo.outputPath("confirmation.png"), fullPage: true });
    expect(ref).toMatch(/^MM-/);
  });
});
