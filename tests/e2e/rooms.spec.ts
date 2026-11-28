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
  await expect(alice.getByText("实际发送码率", { exact: true }).locator("..")).toContainText(/[1-9]\d*\.0 kbps/, { timeout: 15_000 });
  await expect(alice.getByText("最大允许码率", { exact: true }).locator("..")).toContainText(/[1-9]\d*\.\d kbps/);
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
  await expect(bob.getByRole("alert")).toBeVisible();
  await expect(bob).toHaveURL(new URL("/", link).href);
  await expect(bob.getByRole("region", { name: "当前房间" })).toHaveCount(0);
  expect(await bob.evaluate(() => sessionStorage.getItem("meshchat.activeRoom"))).toBeNull();
  expect((await bob.request.get("/api/rooms/" + new URL(link).pathname.split("/").pop())).status()).toBe(404);
  await expect(alice.getByRole("heading", { name: "语音大厅." })).toBeVisible();
  await Promise.all([alice.context().close(), bob.context().close(), carol.context().close()]);
});

async function create(request: APIRequestContext, password?: string) {
  const result = await request.post("/api/rooms", { data: { name: "API 测试", username: "房主", password } });
  expect(result.status()).toBe(201);
  return result.json();
}

async function createInBrowser(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  await page.getByLabel("房间名称").fill(name);
  await page.getByLabel("房间内昵称").fill("Alice");
  await page.getByRole("dialog").getByRole("button", { name: "创建房间", exact: true }).click();
  await expect(page.getByText("信令已连接")).toBeVisible();
  return page.url();
}

async function joinInBrowser(browser: Browser, link: string, name: string) {
  const page = await openClient(browser, link);
  await page.getByLabel("房间内昵称").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "加入房间", exact: true }).click();
  await expect(page.getByText("信令已连接")).toBeVisible();
  return page;
}

test("Standard and Enhanced share the live audio track and recover from processor errors", async ({ page: alice, browser }) => {
  const modelRequests: string[] = [];
  alice.on("request", request => { if (request.resourceType() === "fetch" && new URL(request.url()).pathname.endsWith(".bin")) modelRequests.push(request.url()); });
  await alice.addInitScript(() => {
    const state = { captures: [] as MediaTrackConstraints[], peers: [] as RTCPeerConnection[], processor: undefined as AudioWorkletNode | undefined,
      contexts: 0, worklets: 0, iceRestarts: 0, negotiations: 0, sockets: 0 };
    Object.assign(window, { denoiseTest: state });
    window.AudioContext = class extends AudioContext {
      constructor(options?: AudioContextOptions) { super(options); state.contexts++; }
    };
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        if (name !== "meshchat-rnnoise") return;
        state.processor = this;
        state.worklets++;
      }
    };
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config);
        state.peers.push(this);
        this.addEventListener("negotiationneeded", () => state.negotiations++);
      }
      restartIce() { state.iceRestarts++; super.restartIce(); }
    };
    window.WebSocket = class extends WebSocket {
      constructor(url: URL | string, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(url, location.href).pathname.startsWith("/ws/rooms/")) state.sockets++;
      }
    };
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => {
      state.captures.push(constraints?.audio as MediaTrackConstraints);
      return capture(constraints);
    };
  });
  const link = await createInBrowser(alice, "音频模式测试");
  const bob = await joinInBrowser(browser, link, "Bob");
  try {
    await expect(alice.getByText("已连接 1 人")).toBeVisible();
    const evidence = () => alice.evaluate(() => {
      const { peers, captures, contexts, worklets, iceRestarts, negotiations, sockets } = (window as unknown as { denoiseTest: {
        captures: MediaTrackConstraints[]; peers: RTCPeerConnection[]; processor?: AudioWorkletNode;
        contexts: number; worklets: number; iceRestarts: number; negotiations: number; sockets: number;
      } }).denoiseTest;
      const track = peers[0]?.getSenders().find(sender => sender.track?.kind === "audio")?.track;
      return { captures, contexts, worklets, iceRestarts, negotiations, sockets,
        peers: peers.length, trackId: track?.id, enabled: track?.enabled };
    });
    await expect.poll(async () => (await evidence()).enabled).toBe(true);
    const before = await evidence();
    expect(before).toMatchObject({ contexts: 1, worklets: 0, peers: 1, sockets: 1, iceRestarts: 0 });
    expect(before.captures[0]).toMatchObject({ noiseSuppression: { ideal: true }, echoCancellation: { ideal: true }, autoGainControl: { ideal: true } });
    expect(modelRequests).toHaveLength(0);
    await send(bob, "模式切换前的聊天");
    await expect(alice.getByRole("log")).toContainText("模式切换前的聊天");
    await alice.getByRole("button", { name: "音频设置", exact: true }).click();
    const mode = alice.getByLabel("音频处理模式");
    await expect(mode).toHaveValue("standard");
    await mode.selectOption("enhanced");
    await expect(alice.getByText("增强降噪已运行")).toBeVisible({ timeout: 18_000 });
    await expect(alice.getByRole("switch", { name: /原生降噪/ })).toBeDisabled();
    const ns = alice.locator("dl").filter({ hasText: "AudioContext 采样率" }).locator("div").filter({ hasText: "噪声抑制" });
    await expect(ns.locator("dd")).toContainText(/^关闭/);
    const enhanced = await evidence();
    expect(enhanced.captures.at(-1)).toMatchObject({ noiseSuppression: { exact: false }, echoCancellation: { ideal: true }, autoGainControl: { ideal: true } });
    expect(enhanced).toMatchObject({ trackId: before.trackId, peers: 1, contexts: 1, sockets: 1,
      negotiations: before.negotiations, iceRestarts: 0, worklets: 1, enabled: true });
    expect(modelRequests).toHaveLength(1);
    expect(new URL(modelRequests[0]).origin).toBe(new URL(link).origin);

    await mode.selectOption("standard");
    await expect(alice.getByText("标准音频处理")).toBeVisible();
    await expect(ns.locator("dd")).toContainText(/^开启/);
    await mode.selectOption("enhanced");
    await expect(alice.getByText("增强降噪已运行")).toBeVisible();
    expect(modelRequests).toHaveLength(1);
    await alice.evaluate(() => {
      (window as unknown as { denoiseTest: { processor: AudioWorkletNode } }).denoiseTest.processor.dispatchEvent(new Event("processorerror"));
    });
    await expect(alice.getByText("RNNoise 音频处理器停止运行。")).toBeVisible();
    await expect(ns.locator("dd")).toContainText(/^开启/);
    await expect.poll(async () => (await evidence()).enabled).toBe(true);
    expect(await evidence()).toMatchObject({ trackId: before.trackId, peers: 1, contexts: 1, sockets: 1,
      negotiations: before.negotiations, iceRestarts: 0, worklets: 2, enabled: true });
    await alice.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "当前房间", exact: true }).click();
    await expect(alice.getByRole("log")).toContainText("模式切换前的聊天");
    await send(alice, "回退后继续通信");
    await expect(bob.getByRole("log")).toContainText("回退后继续通信");
  } finally { await bob.context().close(); }
});

test("missing AudioWorklet falls back without requesting model weights", async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, "AudioWorkletNode", { value: undefined }); });
  const models: string[] = [];
  page.on("request", request => { if (request.resourceType() === "fetch" && new URL(request.url()).pathname.endsWith(".bin")) models.push(request.url()); });
  await createInBrowser(page, "兼容模式测试");
  await page.getByRole("button", { name: "音频设置", exact: true }).click();
  await page.getByLabel("音频处理模式").selectOption("enhanced");
  await expect(page.getByText("浏览器不支持 AudioWorklet。")).toBeVisible();
  await expect(page.getByText("增强降噪不可用", { exact: false }).first()).toBeVisible();
  expect(models).toEqual([]);
});

test("a 44.1 kHz context keeps Standard capture and rejects Enhanced", async ({ page }) => {
  await page.addInitScript(() => {
    window.AudioContext = class extends AudioContext {
      constructor(options?: AudioContextOptions) { super({ ...options, sampleRate: 44100 }); }
    };
  });
  await createInBrowser(page, "采样率兼容测试");
  await page.getByRole("button", { name: "音频设置", exact: true }).click();
  await page.getByLabel("音频处理模式").selectOption("enhanced");
  await expect(page.getByText("浏览器无法提供 48 kHz AudioContext。")).toBeVisible();
  await expect(page.getByText("44100 Hz", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: /^标准$/ })).toHaveCount(1);
});

test("lobby navigation preserves the live room, consumes updates and releases the composer", async ({ page: alice, browser, request }) => {
  const requests: string[] = [];
  alice.on("request", request => { if (request.method() === "POST") requests.push(new URL(request.url()).pathname); });
  await alice.addInitScript(() => {
    const counts = { peers: 0, microphones: 0, sockets: 0, weak: false };
    Object.assign(window, { meshTest: counts });
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) { super(config); counts.peers++; }
      async getStats(selector?: MediaStreamTrack | null) {
        const result = await super.getStats(selector);
        if (!counts.weak) return result;
        const rows = new Map();
        result.forEach(stat => rows.set(stat.id, stat.type === "candidate-pair" ? { ...stat, currentRoundTripTime: .42 } : stat));
        return rows as unknown as RTCStatsReport;
      }
    };
    window.WebSocket = class extends WebSocket {
      constructor(url: URL | string, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(url, location.href).pathname.startsWith("/ws/rooms/")) counts.sockets++;
      }
    };
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => { counts.microphones++; return capture(constraints); };
  });
  const link = await createInBrowser(alice, "保留连接测试");
  const bob = await joinInBrowser(browser, link, "Bob");
  const carol = await joinInBrowser(browser, link, "Carol");
  try {
    await expect(alice.getByText("已连接 2 人")).toBeVisible();
    await expect(bob.getByText("已连接 2 人")).toBeVisible();
    await expect(carol.getByText("已连接 2 人")).toBeVisible();
    await send(bob, "切页前的消息");
    await expect(alice.getByRole("log")).toContainText("切页前的消息");
    const counts = () => alice.evaluate(() => (window as unknown as { meshTest: { peers: number; microphones: number; sockets: number; weak: boolean } }).meshTest);
    await expect.poll(async () => (await counts()).microphones).toBe(1);
    const baseline = await counts();
    expect(baseline).toMatchObject({ peers: 2, sockets: 1, microphones: 1 });
    const composer = (page: Page) => page.getByRole("textbox", { name: "聊天消息" });
    await Promise.all([composer(alice).fill("Alice draft"), composer(carol).fill("Carol draft")]);
    await expect(bob.getByText("Alice、Carol 正在输入…")).toBeVisible();

    await alice.getByRole("button", { name: "语音大厅", exact: true }).click();
    const entry = alice.getByRole("region", { name: "当前房间" });
    await expect(alice.getByRole("heading", { name: "语音大厅." })).toBeVisible();
    await expect(entry).toContainText("保留连接测试");
    await expect(entry).toContainText("3 人在线");
    await expect(entry).toContainText("信令已连接");
    await expect(bob.getByText(/Alice.*正在输入/)).toHaveCount(0);
    await composer(carol).fill("");

    const other = await create(request);
    await alice.getByLabel("邀请链接或房间 ID").fill(other.room.id);
    await alice.getByRole("button", { name: "加入房间", exact: true }).click();
    const admission = alice.getByRole("dialog", { name: "加入房间" });
    await admission.getByLabel("房间内昵称").fill("Keep this nickname");
    await admission.getByRole("button", { name: "加入房间", exact: true }).click();
    const confirmation = alice.getByRole("dialog", { name: "切换房间？" });
    await expect(confirmation).toContainText("保留连接测试");
    await confirmation.getByRole("button", { name: "取消" }).click();
    await expect(admission.getByLabel("房间内昵称")).toHaveValue("Keep this nickname");
    await admission.getByRole("button", { name: "关闭弹窗" }).click();
    await send(bob, "大厅收到的消息");
    const notice = alice.getByRole("complementary", { name: "消息通知" });
    await expect(notice.getByRole("button", { name: /保留连接测试.*Bob.*大厅收到的消息/ })).toBeVisible();
    await notice.getByRole("button", { name: /大厅收到的消息/ }).click();
    await expect(alice.getByRole("log")).toContainText("切页前的消息");
    await expect(alice.getByRole("log")).toContainText("大厅收到的消息");
    await expect(alice.getByRole("button", { name: "成员详情 Carol" })).toBeVisible();

    await alice.goBack();
    await expect(entry).toBeVisible();
    await alice.goForward();
    await expect(alice.getByRole("heading", { name: "保留连接测试" })).toBeVisible();
    await alice.getByRole("button", { name: "语音大厅", exact: true }).click();
    await entry.getByRole("button", { name: "返回当前房间" }).click();
    await expect(alice).toHaveURL(link);
    expect(await counts()).toEqual(baseline);
    expect(requests.filter(path => path.endsWith("/leave") || path.endsWith("/join") || path.endsWith("/reconnect"))).toEqual([]);

    await alice.evaluate(() => { (window as unknown as { meshTest: { weak: boolean } }).meshTest.weak = true; });
    const bobCard = alice.getByRole("button", { name: "成员详情 Bob" });
    await expect(bobCard).toHaveAccessibleDescription("连接较弱", { timeout: 8000 });
    await expect(carol.getByRole("button", { name: "成员详情 Bob" })).not.toContainText("连接较弱");
    await alice.getByRole("button", { name: "离开房间" }).click();
    await expect(alice.getByRole("heading", { name: "语音大厅." })).toBeVisible();
    await expect(entry).toHaveCount(0);
    await expect.poll(() => requests.filter(path => path.endsWith("/leave")).length).toBe(1);
    await expect(bob.getByRole("button", { name: "成员详情 Alice" })).toHaveCount(0);
  } finally {
    await Promise.all([bob.context().close(), carol.context().close()]);
  }
});

test("notification preferences use explicit permission and route system clicks to the live room", async ({ page: alice, browser }) => {
  await alice.addInitScript(() => {
    const state = { permission: "default", requests: 0, hidden: false, deliveries: [] as { title: string; options: NotificationOptions }[],
      activate: () => {}, focus: 0, closes: 0 };
    Object.assign(window, { notificationTest: state });
    Object.defineProperty(document, "hidden", { get: () => state.hidden });
    window.focus = () => { state.focus++; };
    Object.defineProperty(window, "Notification", { configurable: true, value: class {
      static get permission() { return state.permission; }
      static async requestPermission() { state.requests++; state.permission = "granted"; return state.permission; }
      onclick?: () => void;
      constructor(title: string, options: NotificationOptions) {
        state.deliveries.push({ title, options });
        state.activate = () => this.onclick?.();
      }
      close() { state.closes++; }
    } });
  });
  const state = () => alice.evaluate(() => {
    const record = (window as unknown as { notificationTest: { activate: () => void; requests: number; hidden: boolean; deliveries: unknown[]; focus: number; closes: number } }).notificationTest;
    return { requests: record.requests, deliveries: record.deliveries, focus: record.focus, closes: record.closes };
  });
  const link = await createInBrowser(alice, "通知测试");
  const bob = await joinInBrowser(browser, link, "Bob");
  try {
    await expect(alice.getByText("已连接 1 人")).toBeVisible();
    await alice.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "设置", exact: true }).click();
    await alice.getByRole("button", { name: "通知", exact: true }).click();
    await expect(alice.getByText("尚未授权系统通知。")).toBeVisible();
    expect((await state()).requests).toBe(0);
    await alice.getByRole("button", { name: "启用系统通知" }).click();
    await expect(alice.getByText("已允许系统通知。")).toBeVisible();
    await alice.getByRole("switch", { name: "页面内通知" }).uncheck();
    await alice.getByRole("switch", { name: "消息声音" }).uncheck();
    await alice.getByRole("button", { name: "保存设置" }).click();
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    await alice.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "当前房间", exact: true }).click();
    const toasts = alice.getByRole("complementary", { name: "消息通知" });
    await send(bob, "房间前台消息");
    await expect(alice.getByRole("log")).toContainText("房间前台消息");
    expect((await state()).deliveries).toHaveLength(0);
    await alice.getByRole("button", { name: "语音大厅", exact: true }).click();
    await send(bob, "页面内通知已关闭");
    await expect(bob.getByText("已送达 1 人")).toHaveCount(2);
    await expect(toasts.getByRole("button")).toHaveCount(0);
    await alice.evaluate(() => { (window as unknown as { notificationTest: { hidden: boolean } }).notificationTest.hidden = true; });
    await send(bob, "系统通知预览");
    await expect.poll(async () => (await state()).deliveries).toEqual([
      { title: "通知测试", options: expect.objectContaining({ silent: true, body: "Bob · 系统通知预览" }) },
    ]);
    await expect(toasts.getByRole("button")).toHaveCount(0);
    await alice.evaluate(() => {
      const state = (window as unknown as { notificationTest: { hidden: boolean; activate(): void } }).notificationTest;
      state.hidden = false;
      state.activate();
    });
    await expect(alice).toHaveURL(link);
    await expect(alice.getByRole("log")).toContainText("系统通知预览");
    expect(await state()).toMatchObject({ focus: 1, closes: 1, requests: 1 });
  } finally { await bob.context().close(); }
});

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
  await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "设置", exact: true }).click();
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

test("direct room navigation keeps form data on cancel and only leaves once on confirmation", async ({ page, request }) => {
  const original = await createInBrowser(page, "Original voice room");
  const target = await create(request, "correct-password");
  const destination = "/room/" + target.room.id;
  const requests: string[] = [];
  page.on("request", outgoing => { if (outgoing.method() === "POST") requests.push(new URL(outgoing.url()).pathname); });
  await page.evaluate(path => {
    history.pushState(null, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, destination);
  const admission = page.getByRole("dialog", { name: "加入房间" });
  await admission.getByLabel("房间内昵称").fill("Switching member");
  await admission.getByLabel("房间密码").fill("wrong-password");
  await admission.getByRole("button", { name: "加入房间", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "切换房间？" });
  await expect(confirmation).toContainText("Original voice room");
  await confirmation.getByRole("button", { name: "取消" }).click();
  await expect(admission.getByLabel("房间密码")).toHaveValue("wrong-password");
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.getItem("meshchat.activeRoom"))).toBe(new URL(original).pathname.split("/").pop());
  await admission.getByRole("button", { name: "加入房间", exact: true }).click();
  await confirmation.getByRole("button", { name: "断开并继续" }).click();
  await expect(page.getByRole("alert")).toContainText("房间密码不正确");
  await expect(page.getByRole("button", { name: "重新加入 Original voice room" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("meshchat.activeRoom"))).toBeNull();
  await admission.getByLabel("房间密码").fill("correct-password");
  await admission.getByRole("button", { name: "加入房间", exact: true }).click();
  await expect(page.getByRole("heading", { name: target.room.name, exact: true })).toBeVisible();
  expect(requests.filter(path => path.endsWith("/leave"))).toHaveLength(1);
  await page.getByRole("button", { name: "音频设置", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/audio$/);
  const sidebar = page.getByRole("region", { name: "当前房间" });
  await expect(sidebar).toContainText("信令已连接");
  await sidebar.getByRole("button", { name: "退出当前房间" }).click();
  await page.getByRole("dialog", { name: "退出当前房间？" }).getByRole("button", { name: "退出当前房间" }).click();
  await expect(sidebar).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/audio$/);
});
