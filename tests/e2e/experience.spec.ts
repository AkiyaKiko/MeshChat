import { expect, test } from "@playwright/test";

test("recent rooms check statuses, refresh stale failures and remove just one ended record", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("meshchat.recent", JSON.stringify(["active", "empty", "ended", "outage", "offline"].map(id =>
      ({ id, name: "History " + id, date: 1760000000000 }))));
  });
  let fixed = false;
  await page.route("**/api/rooms/*", async route => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    if (id === "offline") return route.abort("internetdisconnected");
    if (id === "ended") return route.fulfill({ status: 404, json: { error: "missing" } });
    if (id === "outage" && !fixed) return route.fulfill({ status: 503, json: { error: "unreachable" } });
    await route.fulfill({ json: { room: { id, name: "Server " + id, ownerId: "owner", maxParticipants: 10,
      participantCount: id === "active" ? 3 : 0, hasPassword: false, locked: false } } });
  });
  await page.goto("/");
  const history = page.locator(".recent-panel");
  await expect(history).toContainText("Server active");
  await expect(history).toContainText("活动中 · 3 人在线");
  await expect(history).toContainText("房间存在 · 暂无成员");
  await expect(history.getByText("暂时无法核对房间状态")).toHaveCount(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await history.getByRole("button", { name: "删除记录：History ended" }).click();
  await expect(history).not.toContainText("History ended");
  fixed = true;
  await page.getByRole("button", { name: "重新检查", exact: true }).click();
  await expect(history).toContainText("Server outage");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("meshchat.recent") ?? "[]"));
  expect(saved).toContainEqual({ id: "active", name: "Server active", date: 1760000000000 });
  expect(saved).toHaveLength(4);
});

test("settings history and tab dimensions stay stable while debug logs remain local", async ({ page }) => {
  await page.goto("/settings");
  const sections = page.getByRole("navigation", { name: "设置分类" });
  await expect(sections).toBeVisible();
  const geometry = () => sections.getByRole("button").evaluateAll(buttons =>
    buttons.map(button => { const { x, y, width, height } = button.getBoundingClientRect(); return [x, y, width, height]; }));
  const wide = await geometry();
  await sections.getByRole("button", { name: "网络", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/network$/);
  expect(await geometry()).toEqual(wide);
  await page.goBack();
  await expect(sections.getByRole("button", { name: "音频", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 390, height: 760 });
  const mobile = await geometry();
  await sections.getByRole("button", { name: "调试", exact: true }).click();
  expect(await geometry()).toEqual(mobile);
  await page.getByRole("switch", { name: "启用调试日志" }).check();
  const trigger = page.getByRole("button", { name: "调试控制台", exact: true });
  await trigger.click();
  const console = page.getByRole("complementary", { name: "调试控制台" });
  await page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("credential-never-in-logs") }));
    window.dispatchEvent(new PromiseRejectionEvent("unhandledrejection", { promise: Promise.resolve(), reason: "raw-password-never-in-logs" }));
  });
  await console.getByLabel("日志级别").selectOption("error");
  await expect(console).toContainText("Uncaught browser error");
  await expect(console).toContainText("Unhandled promise rejection");
  await expect(console).not.toContainText("credential-never-in-logs");
  await console.getByRole("checkbox").first().check();
  await console.getByRole("button", { name: "复制选中" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Uncaught browser error");
  await trigger.click();
  await expect(console).toHaveCount(0);
});

test("microphone monitoring reuses capture and releases the local preview on navigation", async ({ page }) => {
  await page.addInitScript(() => {
    const init = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const tracks: MediaStreamTrack[] = [];
    Object.defineProperty(window, "previewTracks", { value: tracks });
    navigator.mediaDevices.getUserMedia = async options => {
      const stream = await init(options);
      tracks.push(...stream.getAudioTracks());
      return stream;
    };
  });
  await page.goto("/settings/audio");
  const status = () => page.evaluate(() => (window as unknown as { previewTracks: MediaStreamTrack[] }).previewTracks.map(track => track.readyState));
  await page.getByRole("button", { name: "监听麦克风" }).click();
  await expect(page.getByText("建议佩戴耳机进行监听", { exact: false })).toBeVisible();
  await expect.poll(status).toEqual(["live"]);
  await page.getByLabel("麦克风噪声门", { exact: true }).selectOption("manual");
  await expect(page.getByRole("slider", { name: /噪声门阈值/ })).toHaveValue("-48");
  await expect(page.getByText("输入电平", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "网络" }).click();
  await expect.poll(status).toEqual(["ended"]);
});
