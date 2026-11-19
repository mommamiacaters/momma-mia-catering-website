/**
 * Cart drawer at phone width: change a build's quantity with the stepper,
 * stay above each meal plan's minimum (warn + remove all + undo) and clear the whole order (confirm + undo).
 * Local only: nothing is ordered or written to the database.
 */
import { test, expect } from "@playwright/test";

test.describe("Cart drawer quantity / remove / clear", () => {
  test("a build can be resized, removed and restored on mobile", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    // Check-a-Lunch: a 15-box minimum, so the "below minimum" rule applies.
    await page.goto("/services/check-a-lunch");
    await page.getByRole("button", { name: /Select This Plan/i }).first().click();
    await page.locator("button", { hasText: /^Your Order/ }).first().click();

    const drawer = page.getByRole("dialog", { name: "Your order" });
    const qty = drawer.getByRole("textbox", { name: /quantity$/ }).first();
    await expect(qty).toBeInViewport({ ratio: 1 });
    const start = Number(await qty.inputValue());

    // + adds one identical box; typing jumps straight to a number.
    await drawer.getByRole("button", { name: /^One more / }).first().click();
    await expect(qty).toHaveValue(String(start + 1));
    await qty.fill(String(start + 5));
    await qty.press("Enter");
    await expect(qty).toHaveValue(String(start + 5));
    // − takes one away again.
    await drawer.getByRole("button", { name: /^One fewer / }).first().click();
    await expect(qty).toHaveValue(String(start + 4));

    // Escape cancels a typed edit and leaves the drawer open.
    await qty.fill("40");
    await qty.press("Escape");
    await expect(qty).toHaveValue(String(start + 4));
    await expect(drawer).toBeVisible();

    // Leaving the meal plan below its minimum (but not empty) warns first.
    await qty.fill("3");
    await qty.press("Enter");
    const warn = drawer.getByRole("group", { name: /Confirm removing/ });
    await expect(warn).toContainText("Can’t go below");
    await drawer.getByRole("button", { name: "Keep" }).click();
    await expect(qty).toHaveValue(String(start + 4));

    // …and "Remove all" takes the whole meal plan out; Undo restores it.
    await qty.fill("3");
    await qty.press("Enter");
    await drawer.getByRole("button", { name: "Remove all" }).click();
    await expect(drawer.getByRole("status")).toContainText("Removed");
    await drawer.getByRole("button", { name: "Undo" }).click();
    await expect(qty).toHaveValue(String(start + 4));

    // Going to 0 on the plan's only line just removes it (no prompt), with Undo.
    await qty.fill("0");
    await qty.press("Enter");
    await expect(drawer.getByText("Your bag is empty")).toBeVisible();
    await drawer.getByRole("button", { name: "Undo" }).click();
    await expect(qty).toHaveValue(String(start + 4));

    // Clear the whole order, then undo.
    await drawer.getByRole("button", { name: "Clear order" }).click();
    await drawer.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(drawer.getByText("Your bag is empty")).toBeVisible();
    await drawer.getByRole("button", { name: "Undo" }).click();
    await expect(qty).toHaveValue(String(start + 4));
  });
});
