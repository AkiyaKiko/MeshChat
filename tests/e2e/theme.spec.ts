import { expect, test } from "@playwright/test";

test("theme follows the system until a choice is made and remembers that choice", async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "深色模式" });
  const root = page.locator("html");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(root).toHaveCSS("color-scheme", "dark");
  await page.screenshot({ path: testInfo.outputPath("dark-lobby.png"), fullPage: true });

  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("房间名称")).toHaveCSS("color-scheme", "dark");
  await page.screenshot({ path: testInfo.outputPath("dark-dialog.png") });
  await page.keyboard.press("Escape");

  await page.emulateMedia({ colorScheme: "light" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(root).toHaveCSS("color-scheme", "dark");

  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(root).toHaveCSS("color-scheme", "dark");

  await page.emulateMedia({ colorScheme: "dark" });
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(root).toHaveCSS("color-scheme", "light");
});
