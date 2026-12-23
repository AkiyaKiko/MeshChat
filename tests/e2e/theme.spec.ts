import { expect, test } from "@playwright/test";

test("theme follows the system until a choice is made and remembers that choice", async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "深色模式" });
  const root = page.locator("html");
  const create = page.getByRole("button", { name: "创建房间", exact: true });
  await expect(root).toHaveAttribute("data-k-style", "studio");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(root).toHaveCSS("color-scheme", "dark");
  await expect(root).toHaveCSS("background-color", "rgb(25, 26, 32)");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", /\/meshchat-dark\.svg$/);
  await expect(page.locator(".brand-icon")).toHaveCSS("color", "rgb(33, 35, 68)");
  await expect(create).toHaveCSS("background-color", "rgb(175, 178, 248)");
  await page.screenshot({ path: testInfo.outputPath("dark-lobby.png"), fullPage: true });

  await create.click();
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
  await expect(root).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", /\/meshchat\.svg$/);
  await expect(page.locator(".brand-icon")).toHaveCSS("background-color", "rgb(93, 97, 181)");
  await expect(create).toHaveCSS("background-color", "rgb(93, 97, 181)");
});

test("Komponents animations follow the system motion preference", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const lobby = page.getByRole("main");
  const create = page.getByRole("button", { name: "创建房间", exact: true });
  const dialog = page.getByRole("dialog");
  await expect(lobby).toHaveCSS("animation-name", "k-enter");
  await expect(create).toHaveAttribute("data-k-hover", "lift");
  await create.click();
  await expect(dialog).toHaveAttribute("data-k-motion", "zoom");
  await expect(dialog).toHaveCSS("animation-name", "k-enter");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(lobby).toHaveCSS("animation-name", "none");
  await create.click();
  await expect(dialog).toHaveCSS("animation-name", "none");
  await expect(dialog.getByLabel("房间名称")).toBeVisible();
});
