/**
 * Regression: switching dish categories on a service page must not leave blank
 * scroll space below the footer. Inactive category grids stay mounted (absolute,
 * hidden); before the fix a tall hidden grid (Main Dish) still extended the
 * document, so a shorter tab (Side Dish, Rice…) scrolled past the footer.
 */
import { test, expect, type Page } from "@playwright/test";

async function blankBelowFooter(page: Page): Promise<number> {
  return page.evaluate(() => {
    const footer = document.querySelector("footer");
    if (!footer) return -1;
    const footerBottom = footer.getBoundingClientRect().bottom + window.scrollY;
    return Math.round(document.documentElement.scrollHeight - footerBottom);
  });
}

test.describe("Check-a-Lunch dish tabs", () => {
  test("switching to shorter categories leaves no space below the footer", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1288, height: 680 });
    await page.goto("/services/check-a-lunch");
    await page.getByRole("button", { name: /Select This Plan/i }).first().click();

    for (const tab of [/^Side Dish/, /^Rice/, /^Main Dish/]) {
      await page.locator("button", { hasText: tab }).first().click();
      await expect.poll(() => blankBelowFooter(page), { timeout: 5_000 }).toBeLessThanOrEqual(1);
    }
  });
});
