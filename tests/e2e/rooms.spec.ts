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
  await alice.getByRole("dialog").getByRole("button", { name: "创建房间", exact: true }).click();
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
  await bob.getByRole("dialog").getByRole("button", { name: "加入房间", exact: true }).click();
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
  await carol.getByRole("dialog").getByRole("button", { name: "加入房间", exact: true }).click();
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
  await bob.reload();
  await expect(bob.getByText("信令已连接")).toBeVisible();
  await expect(bob.getByRole("dialog")).toHaveCount(0);
  await expect(alice.getByRole("button", { name: "成员详情 Bob" })).toHaveCount(1);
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

async function create(request: APIRequestContext, password?: string) {
  const result = await request.post("/api/rooms", { data: { name: "API 测试", username: "房主", password } });
  expect(result.status()).toBe(201);
  return result.json();
}

const bearer = (memberToken: string) => ({ Authorization: "Bearer " + memberToken });

function socketFor(baseURL: string | undefined, id: string, ticket: string) {
  const url = new URL("/ws/rooms/" + id, baseURL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(url, ["meshchat", ticket]);
}

const closeCode = (socket: WebSocket) => new Promise<number>(resolve => {
  socket.addEventListener("close", e => resolve(e.code), { once: true });
});

test("reserves 20 seats and transfers ownership when the host leaves", async ({ request, baseURL }) => {
  const owner = await create(request);
  const url = "/api/rooms/" + owner.room.id;
  const joins = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    request.post(url + "/join", { data: { username: "成员 " + i } })));
  expect(joins.map(r => r.status()).sort()).toEqual([...Array(19).fill(200), 409]);
  const guests = await Promise.all(joins.filter(r => r.ok()).map(r => r.json()));
  const admissions = [owner, ...guests];
  expect(new Set(admissions.map(a => a.self.userId)).size).toBe(20);
  expect(new Set(admissions.map(a => a.memberToken)).size).toBe(20);
  for (const admission of admissions) {
    expect(admission.memberToken).toMatch(/^[a-f0-9]{64}$/);
    expect(admission.memberToken).not.toBe(admission.ticket);
    expect(admission.memberToken).not.toBe(admission.self.userId);
  }
  const sockets = admissions.map(a => socketFor(baseURL, owner.room.id, a.ticket));
  try {
    await expect.poll(async () => (await (await request.get(url)).json()).room.participantCount).toBe(20);
    const replay = socketFor(baseURL, owner.room.id, owner.ticket);
    expect(await closeCode(replay)).toBe(1006);
    expect((await request.delete(url, { headers: bearer(guests[0].memberToken) })).status()).toBe(403);
    const ownerClosed = closeCode(sockets[0]);
    expect((await request.post(url + "/leave", { headers: bearer(owner.memberToken) })).status()).toBe(200);
    expect(await ownerClosed).toBe(1000);
    expect((await request.post(url + "/reconnect", { headers: bearer(owner.memberToken) })).status()).toBe(401);
    const { room } = await (await request.get(url)).json();
    expect(room.participantCount).toBe(19);
    const successor = guests.find(g => g.self.participantId === room.ownerId);
    expect(successor).toBeDefined();
    expect((await request.delete(url, { headers: bearer(successor.memberToken) })).status()).toBe(200);
  } finally {
    for (const socket of sockets) socket.close();
  }
});

test("isolates room tokens and applies password or lock changes to new admissions", async ({ request, baseURL }) => {
  const owner = await create(request, "original");
  const other = await create(request);
  const url = "/api/rooms/" + owner.room.id;
  const socket = socketFor(baseURL, owner.room.id, owner.ticket);
  try {
    await expect.poll(async () => (await (await request.get(url)).json()).room.participantCount).toBe(1);
    const auth = bearer(owner.memberToken);
    const forged = { username: "房主", userId: owner.self.userId, role: "owner", owner: true };
    expect((await request.patch(url, { headers: bearer(other.memberToken), data: { locked: true } })).status()).toBe(401);
    expect((await request.delete(url + "?memberToken=ignored")).status()).toBe(401);
    expect((await request.patch(url, { headers: { "X-User": owner.self.userId, ...bearer("0".repeat(64)) }, data: { locked: true } })).status()).toBe(401);
    expect((await request.post(url + "/join", { data: forged })).status()).toBe(403);
    const pending = await (await request.post(url + "/join", { data: { ...forged, password: "original" } })).json();
    expect(pending.self.userId).not.toBe(owner.self.userId);
    expect(pending.room.ownerId).toBe(owner.self.participantId);
    expect((await request.patch(url, { headers: auth, data: { password: "updated" } })).status()).toBe(200);
    expect((await request.post(url + "/reconnect", { headers: bearer(pending.memberToken) })).status()).toBe(401);
    expect((await request.post(url + "/join", { data: { ...forged, password: "original" } })).status()).toBe(403);
    expect((await request.post(url + "/join", { data: { ...forged, password: "updated" } })).status()).toBe(200);
    expect((await request.patch(url, { headers: auth, data: { locked: true } })).status()).toBe(200);
    expect((await request.post(url + "/join", { data: { ...forged, password: "updated" } })).status()).toBe(423);
  } finally {
    socket.close();
  }
});

test("empty room expires after the rejoin window", async ({ request }) => {
  const owner = await create(request);
  const url = "/api/rooms/" + owner.room.id;
  expect((await request.post(url + "/leave", { headers: bearer(owner.memberToken) })).ok()).toBe(true);
  expect((await request.get(url)).ok()).toBe(true);
  await expect.poll(async () => (await request.get(url)).status(), { intervals: [5000], timeout: 52_000 }).toBe(404);
});

test("custom TURN gathers a real relay candidate without sending credentials to the Worker", async ({ page }) => {
  const { PLAYWRIGHT_TURN_URL: url, PLAYWRIGHT_TURN_USERNAME: username, PLAYWRIGHT_TURN_PASSWORD: password } = process.env;
  test.skip(!url || !username || !password, "Requires a local TURN test server");
  await page.goto("/");
  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  await page.getByLabel("房间名称").fill("中继测试");
  await page.getByRole("dialog").getByRole("button", { name: "创建房间", exact: true }).click();
  await expect(page.getByText("信令已连接")).toBeVisible();
  const requests: string[] = [];
  page.on("request", request => requests.push(request.url() + (request.postData() ?? "")));
  await page.getByRole("button", { name: "偏好设置", exact: true }).click();
  await page.getByRole("button", { name: "网络", exact: true }).click();
  const probe = page.getByRole("button", { name: "应用并测试 TURN" });
  await expect(probe).toBeDisabled();
  await page.getByLabel("TURN 地址").fill(`${url}, turns:127.0.0.1:5349`);
  await page.getByLabel("TURN 用户名").fill(username!);
  await page.getByLabel("TURN 密码").fill(password!);
  await probe.click();
  await expect(page.getByRole("status")).toContainText("已成功获取 TURN 中继候选地址", { timeout: 15_000 });
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("meshchat.settings.v1"))).not.toMatch(/turnUrl|turnPassword|turnUsername/);
});
