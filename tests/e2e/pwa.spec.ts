import { createServer, type Server } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { expect, test, type Page } from "@playwright/test";

let server: Server;
let origin: string;
let revision = 0;
const folder = resolve("dist/client");
const mime: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".svg": "image/svg+xml", ".bin": "application/octet-stream",
};

test.beforeAll(async () => {
  readFileSync(resolve(folder, "sw.js"));
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path.startsWith("/api/")) {
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end('{"online":true}');
      return;
    }
    const requested = path === "/" || /^\/(?:settings|room)(?:\/|$)/.test(path) ? "/index.html" : path;
    const file = resolve(folder, "." + requested);
    if (!file.startsWith(folder + sep)) { response.writeHead(404).end(); return; }
    try {
      const body = readFileSync(file);
      response.setHeader("Content-Type", mime[extname(file)] ?? "application/octet-stream");
      response.setHeader("Cache-Control", "no-store");
      if (path === "/sw.js") response.end(body.toString() + "\n/* revision " + revision + " */");
      else response.end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("PWA test server did not bind");
  origin = "http://127.0.0.1:" + address.port;
});

test.afterAll(() => { server?.close(); });

async function controlled(page: Page) {
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
}

test("the production manifest has usable icons, while the service worker only caches static resources", async ({ page, context }) => {
  await page.goto(origin + "/settings/network");
  await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
  const manifest = await (await page.request.get(origin + "/manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ name: "MeshChat", display: "standalone", scope: "/", start_url: "/" });
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: "192x192" }), expect.objectContaining({ sizes: "512x512", purpose: "maskable" }),
  ]));
  for (const path of [...manifest.icons.map((icon: { src: string }) => icon.src), "/icons/apple-touch-icon.png"]) {
    expect((await page.request.get(origin + path)).headers()["content-type"]).toBe("image/png");
  }
  await controlled(page);
  const names = readdirSync(resolve(folder, "assets"));
  const rnnoise = "/assets/" + names.find(name => /^rnnoise-.+\.bin$/.test(name));
  const cacheSize = (path: string) => page.evaluate(async url => (await (await fetch(url)).arrayBuffer()).byteLength, path);
  expect(await cacheSize(rnnoise)).toBe(3_544_320);
  await expect.poll(() => page.evaluate(async url => Boolean(await caches.match(url)), rnnoise)).toBe(true);
  expect(await page.evaluate(async () => (await fetch("/api/rooms/probe")).status)).toBe(200);
  expect(await page.evaluate(async () => Boolean(await caches.match("/api/rooms/probe")))).toBe(false);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText("当前处于离线状态。加入房间和通话需要网络。")).toBeVisible();
  await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
  expect(await cacheSize(rnnoise)).toBe(3_544_320);
  expect(await page.evaluate(() => fetch("/api/rooms/probe").then(() => false, () => true))).toBe(true);
});

test("Chromium installation uses the native prompt and iOS shows the home screen instructions", async ({ page, browser }) => {
  await page.goto(origin);
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.assign(event, { prompt: async () => { document.body.dataset.prompted = "yes"; }, userChoice: Promise.resolve({ outcome: "accepted" }) });
    window.dispatchEvent(event);
  });
  await page.getByRole("button", { name: "安装 MeshChat", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-prompted", "yes");
  await expect(page.getByRole("button", { name: "安装 MeshChat", exact: true })).toHaveCount(0);
  const ios = await browser.newPage({ locale: "zh-CN", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1" });
  try {
    await ios.goto(origin);
    await ios.getByRole("button", { name: "安装 MeshChat", exact: true }).click();
    await expect(ios.getByRole("dialog")).toContainText("添加到主屏幕");
  } finally { await ios.close(); }
});

test("a waiting worker never reloads a voice session and only updates after confirmation", async ({ page }) => {
  await page.goto(origin);
  await controlled(page);
  const id = "pwa-voice";
  const participant = { userId: "user", participantId: "member", username: "Member", muted: false };
  const room = { id, name: "PWA voice room", ownerId: "user", maxParticipants: 5, participantCount: 1, hasPassword: false, locked: false };
  await page.route("**/api/rooms/" + id + "/reconnect", route => route.fulfill({
    json: { room, self: participant, expiresAt: Date.now() + 180000, ticket: "test-only" },
  }));
  await page.routeWebSocket("**/ws/rooms/" + id, socket => socket.send(JSON.stringify({
    type: "room.snapshot", room, selfId: participant.participantId, participants: [participant],
  })));
  await page.evaluate(roomId => {
    sessionStorage.setItem("meshchat.activeRoom", roomId);
    sessionStorage.setItem("meshchat.member." + roomId, JSON.stringify({ memberToken: "a".repeat(64), expiresAt: Date.now() + 180000 }));
  }, id);
  await page.goto(origin + "/room/" + id);
  await expect(page.getByText("信令已连接")).toBeVisible();
  revision++;
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
  await expect(page.locator(".app-toast").getByText("MeshChat 有新版本。")).toBeVisible();
  await page.locator(".app-toast").getByRole("button", { name: "查看更新" }).click();
  const update = page.getByRole("dialog", { name: "MeshChat 有新版本。" });
  await expect(update.getByRole("button", { name: "立即更新" })).toBeDisabled();
  await update.getByRole("button", { name: "稍后更新" }).click();
  await expect(page).toHaveURL(origin + "/room/" + id);
  await expect(page.getByText("信令已连接")).toBeVisible();
  await page.getByRole("button", { name: "离开房间", exact: true }).click();
  await expect(page.getByRole("heading", { name: "语音大厅." })).toBeVisible();
  await page.getByRole("button", { name: "查看更新" }).click();
  const navigation = page.waitForEvent("framenavigated", { predicate: frame => frame === page.mainFrame() });
  await update.getByRole("button", { name: "立即更新" }).click();
  await navigation;
  await expect(page.getByRole("heading", { name: "语音大厅." })).toBeVisible();
});
