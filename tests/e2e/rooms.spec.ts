import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

async function openClient(browser: Browser, invite?: string, exerciseReconnect = false) {
  const context = await browser.newContext({
    locale: "zh-CN",
    permissions: ["microphone", "clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  if (exerciseReconnect) {
    await page.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(url: URL | string, protocols?: string | string[]) {
          super(url, protocols);
          if (String(url).includes("/ws/rooms/")) {
            window.addEventListener("test:disconnect-signaling", () => this.close(4000, "test"), { once: true });
          }
        }
      };
    });
  }
  await page.goto(invite ?? "/");
  return page;
}

async function send(page: Page, text: string) {
  await page.getByRole("textbox", { name: "聊天消息" }).fill(text);
  await page.getByRole("button", { name: "发送消息" }).click();
}

test("lobby and creation form fit desktop and phone viewports", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "语音大厅." })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("lobby-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "创建房间", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "加入房间", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("lobby-phone.png"), fullPage: true });
  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("房间名称")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
});

test("three browser sessions share a protected voice room and sync chat history", async ({ browser }) => {
  const alice = await openClient(browser);
  await alice.getByRole("button", { name: "创建房间", exact: true }).click();
  await alice.getByLabel("房间名称").fill("多人语音测试");
  await alice.getByLabel("房间内昵称").fill("Alice");
  await alice.getByLabel("房间密码").fill("mesh-test");
  await alice.getByRole("button", { name: "登录并创建房间" }).click();
  await expect(alice.getByRole("heading", { name: "多人语音测试" })).toBeVisible();
  await expect(alice.getByText("信令已连接")).toBeVisible();
  await alice.getByRole("button", { name: "复制邀请链接" }).click();
  await expect(alice.getByRole("button", { name: "已复制" })).toBeVisible();
  const link = await alice.evaluate(() => navigator.clipboard.readText());
  expect(new URL(link).pathname).toBe(new URL(alice.url()).pathname);
  expect(new URL(link).search).toBe("");

  const bob = await openClient(browser, link, true);
  await bob.getByLabel("房间内昵称").fill("Bob");
  await bob.getByLabel("房间密码").fill("wrong");
  await bob.getByRole("button", { name: "登录并加入房间" }).click();
  await expect(bob.getByRole("alert")).toContainText("房间密码不正确");
  await bob.getByLabel("房间密码").fill("mesh-test");
  await bob.getByRole("dialog").getByRole("button", { name: "加入房间", exact: true }).click();
  await expect(alice.getByRole("button", { name: "成员详情 Bob" })).toBeVisible();
  const bobCard = alice.getByRole("button", { name: "成员详情 Bob" });
  await expect(bobCard).toContainText(/IPv[46] 直连|未知/, { timeout: 18_000 });
  await bobCard.click();
  await expect(alice.getByText("音频码率", { exact: true }).locator("..")).toContainText(/[1-9]\d*\.0 kbps/, { timeout: 15_000 });
  await alice.getByRole("button", { name: "关闭弹窗" }).click();
  await expect(bob.getByRole("button", { name: "静音", exact: true })).toBeVisible();
  await bob.getByRole("button", { name: "静音", exact: true }).click();
  await expect(bobCard.getByLabel("已静音")).toBeVisible();
  await send(alice, "这条消息同时用于历史同步 👋");
  await expect(bob.getByRole("log")).toContainText("这条消息同时用于历史同步 👋");
  await expect(alice.getByText("已送达 1 人")).toBeVisible();
  await alice.getByRole("button", { name: "深色模式" }).click();
  await expect(alice.getByRole("log")).toContainText("这条消息同时用于历史同步 👋");
  await expect(alice.getByText("信令已连接")).toBeVisible();

  const carol = await openClient(browser, link);
  await carol.getByLabel("房间内昵称").fill("Carol");
  await carol.getByLabel("房间密码").fill("mesh-test");
  await carol.getByRole("button", { name: "登录并加入房间" }).click();
  await expect(carol.getByRole("log").getByText("这条消息同时用于历史同步 👋", { exact: true })).toHaveCount(1, { timeout: 15_000 });
  await expect(carol.getByRole("button", { name: "成员详情 Bob" })).toContainText(/IPv[46] 直连|未知/);
  await carol.getByRole("combobox", { name: "界面语言" }).selectOption("ja");
  await expect(carol.getByRole("log", { name: "チャット履歴" })).toContainText("这条消息同时用于历史同步 👋");
  await expect(carol.getByText("シグナリング接続済み")).toBeVisible();
  await carol.getByRole("combobox", { name: "表示言語" }).selectOption("zh-CN");
  await send(carol, "收到邀请");
  await expect(bob.getByRole("log")).toContainText("收到邀请");
  await expect(alice.getByRole("log")).toContainText("收到邀请");

  await alice.getByRole("button", { name: "房间设置" }).click();
  await alice.getByRole("button", { name: "锁定", exact: true }).click();
  await expect(alice.getByRole("button", { name: "解除锁定" })).toBeVisible();
  await alice.getByRole("button", { name: "关闭弹窗" }).click();
  await bob.evaluate(() => window.dispatchEvent(new Event("test:disconnect-signaling")));
  await expect(bob.getByText("正在重连")).toBeVisible();
  await expect(bob.getByText("信令已连接")).toBeVisible();
  await expect(bob.getByText("已连接 2 人")).toBeVisible();
  await send(bob, "重连后仍然可以聊天");
  await expect(alice.getByRole("log")).toContainText("重连后仍然可以聊天");
  await alice.getByRole("button", { name: "成员详情 Carol" }).click();
  await alice.getByRole("button", { name: "移出房间" }).click();
  await alice.getByRole("button", { name: "确认移出此成员" }).click();
  await expect(carol.getByRole("alert")).toContainText("房主已将你移出房间");
  await expect(alice.getByRole("button", { name: "成员详情 Carol" })).toHaveCount(0);
  await alice.getByRole("button", { name: "房间设置" }).click();
  await alice.getByRole("button", { name: "关闭房间", exact: true }).click();
  await alice.getByRole("button", { name: "确认关闭" }).click();
  await expect(bob.getByRole("alert")).toContainText("房主已关闭房间");
  await expect(alice.getByRole("heading", { name: "语音大厅." })).toBeVisible();
  await Promise.all([alice.context().close(), bob.context().close(), carol.context().close()]);
});

async function session(request: APIRequestContext) {
  const result = await request.post("/api/auth/session");
  expect(result.status()).toBe(201);
  const { token } = await result.json();
  return { Authorization: "Bearer " + token };
}

test("server enforces 20 participants and checks permissions", async ({ request, baseURL }) => {
  const owner = await session(request);
  const creation = await request.post("/api/rooms", { headers: owner, data: { name:"容量测试", username:"房主" } });
  expect(creation.status()).toBe(201);
  const { room, ticket } = await creation.json();
  const url = "/api/rooms/" + room.id;
  // Unused WebSocket tickets reserve seats to avoid over-admission during concurrent joins.
  const guest = await session(request);
  expect((await request.delete(url, { headers: guest })).status()).toBe(403);
  expect((await request.post("/api/turn/cloudflare/credentials", { headers: guest, data: { roomId: room.id } })).status()).toBe(403);
  const joins = await Promise.all(Array.from({ length: 20 }, async (_, i) => request.post(url + "/join", {
    headers: i === 0 ? guest : await session(request), data: { username: "成员 " + i },
  })));
  expect(joins.map(r => r.status()).sort()).toEqual([...Array(19).fill(200), 409]);
  const guests = await Promise.all(joins.filter(entry => entry.ok()).map(async entry => (await entry.json()).ticket));
  const ws = new URL("/ws/rooms/" + room.id, baseURL);
  ws.protocol = ws.protocol === "https:" ? "wss:" : "ws:";
  const sockets = [ticket, ...guests].map(item => new WebSocket(ws, ["meshchat", item]));
  try {
    await expect.poll(async () => (await (await request.get(url)).json()).room.participantCount).toBe(20);
    const ownerClosed = new Promise<number>(resolve => sockets[0].addEventListener("close", e => resolve(e.code), { once: true }));
    await request.delete("/api/auth/session", { headers: owner });
    await expect(ownerClosed).resolves.toBe(1000);
    expect((await request.post(url + "/join", { headers: owner, data: { username: "房主" } })).status()).toBe(401);
    await expect.poll(async () => (await (await request.get(url)).json()).room.participantCount).toBe(19);
  } finally {
    for (const socket of sockets) socket.close();
  }
});

test("empty room expires after the rejoin window", async ({ request }) => {
  const headers = await session(request);
  const creation = await request.post("/api/rooms", { headers, data: { name:"空房清理", username:"房主" } });
  expect(creation.status()).toBe(201);
  const { room } = await creation.json();
  const url = "/api/rooms/" + room.id;
  expect((await request.post(url + "/leave", { headers, data: {} })).ok()).toBe(true);
  expect((await request.get(url)).ok()).toBe(true);
  await expect.poll(async () => (await request.get(url)).status(), { intervals: [5000], timeout: 52_000 }).toBe(404);
});
