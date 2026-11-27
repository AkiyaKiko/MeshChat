import { expect, test } from "@playwright/test";

test("switches between three languages and localizes room errors", async ({ browser }) => {
  const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
    await expect(page.getByRole("heading", { name: "ボイスロビー." })).toBeVisible();
    await page.getByRole("combobox", { name: "表示言語" }).selectOption("en");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { name: "Voice lobby." })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByRole("button", { name: "Preferences" }).click();
    await expect(page.getByRole("switch", { name: "Join and leave sounds" })).toBeChecked();
    await page.getByRole("button", { name: "Close settings" }).click();
    await page.getByRole("textbox", { name: "Invite link or room ID" }).fill("84929858-0a15-49ca-a8cf-791309b46507");
    await page.getByRole("button", { name: "Join room", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("The room does not exist or has ended.");
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("combobox", { name: "Language" }).selectOption("zh-CN");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("heading", { name: "语音大厅." })).toBeVisible();
  } finally {
    await context.close();
  }
});
