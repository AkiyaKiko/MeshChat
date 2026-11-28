import { expect, test, type Browser, type Page } from "@playwright/test";

async function create(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  await page.getByLabel("房间名称").fill(name);
  await page.getByLabel("房间内昵称").fill("Alice");
  await page.getByRole("dialog").getByRole("button", { name: "创建房间", exact: true }).click();
  await expect(page.getByText("信令已连接", { exact: true })).toBeVisible();
  return page.url();
}

async function join(browser: Browser, url: string, name: string) {
  const context = await browser.newContext({ locale: "zh-CN", permissions: ["microphone"] });
  const page = await context.newPage();
  await page.goto(url);
  await page.getByLabel("房间内昵称").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "加入房间", exact: true }).click();
  await expect(page.getByText("信令已连接", { exact: true })).toBeVisible();
  return page;
}

async function choose(page: Page, name: string, mime: string, options: { width?: number; pad?: number } = {}) {
  await page.evaluate(async ({ name, mime, options }) => {
    const canvas = document.createElement("canvas");
    canvas.width = options.width ?? 80;
    canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#26a269";
    ctx.fillRect(0, 0, 30, 30);
    let blob: Blob;
    if (mime === "image/svg+xml") blob = new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], { type: mime });
    else if (mime === "image/gif") blob = new Blob([Uint8Array.from([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0,
      255, 0, 0, 0, 0, 0, 33, 249, 4, 0, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59])], { type: mime });
    else blob = await new Promise(resolve => canvas.toBlob(value => resolve(value!), mime, .85));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const data = new DataTransfer();
    const padding = Math.max(0, (options.pad ?? 0) - blob.size);
    data.items.add(new File([blob, new Uint8Array(padding)], name, { type: mime }));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { name, mime, options });
}

test("emoji categories, search, keyboard, selection and P2P history work with Unicode text", async ({ page: alice, browser }) => {
  const url = await create(alice, "Emoji test");
  const bob = await join(browser, url, "Bob");
  try {
    await expect(alice.getByText("已连接 1 人", { exact: true })).toBeVisible();
    const input = alice.getByRole("textbox", { name: "聊天消息" });
    await input.fill("AreplaceB");
    await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(1, 8));
    const trigger = alice.getByRole("button", { name: "Emoji", exact: true });
    await trigger.click();
    const picker = alice.getByRole("region", { name: "Emoji", exact: true });
    await picker.getByRole("button", { name: "动物", exact: true }).click();
    await expect(picker.getByRole("button", { name: "猫", exact: true })).toBeVisible();
    const search = picker.getByRole("searchbox");
    await search.fill("heart");
    await search.press("ArrowDown");
    await alice.keyboard.press("Enter");
    await expect(input).toHaveValue("A❤️B");
    await picker.getByRole("button", { name: "爱心 喜欢", exact: true }).click();
    await expect(input).toHaveValue("A❤️😍B");
    await alice.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await alice.getByRole("button", { name: "发送消息" }).click();
    await expect(bob.getByRole("log")).toContainText("A❤️😍B");
    await expect(alice.getByRole("log")).toContainText("已送达 1 人");
    const late = await join(browser, url, "Late");
    try { await expect(late.getByRole("log")).toContainText("A❤️😍B"); }
    finally { await late.context().close(); }
  } finally { await bob.context().close(); }
});

test("images stay P2P with local compression, confirmed sending, preview and history", async ({ page: alice, browser }) => {
  await alice.addInitScript(() => {
    const sent = { files: 0, max: 0, metadata: 0 };
    Object.defineProperty(window, "sentImages", { value: sent });
    const original = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data: Parameters<RTCDataChannel["send"]>[0]) {
      if (this.label === "meshchat-files" && data instanceof ArrayBuffer) {
        sent.files++;
        sent.max = Math.max(sent.max, data.byteLength);
      }
      if (this.label === "meshchat-chat" && typeof data === "string" && JSON.parse(data).message?.type === "image") {
        sent.metadata += data.length;
      }
      Reflect.apply(original, this, [data]);
    };
  });
  const url = await create(alice, "Image test");
  const bob = await join(browser, url, "Bob");
  const serverPosts: string[] = [];
  alice.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/") && request.method() !== "GET") serverPosts.push(request.postData() ?? "");
  });
  try {
    await expect(alice.getByText("已连接 1 人", { exact: true })).toBeVisible();
    await choose(alice, "unsupported.svg", "image/svg+xml");
    await expect(alice.getByRole("alert")).toContainText("请选择有效的");
    await choose(alice, "over.png", "image/png", { pad: 20_000_001 });
    await expect(alice.getByRole("alert").filter({ hasText: "原始图片不能超过" })).toBeVisible();
    await choose(alice, "large.gif", "image/gif", { pad: 2_000_001 });
    let dialog = alice.getByRole("dialog", { name: "图片需要压缩才能发送" });
    await expect(dialog).toContainText("GIF 动画将丢失");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(bob.getByRole("log").getByRole("img")).toHaveCount(0);

    for (const [name, mime] of [["photo.jpg", "image/jpeg"], ["animated.gif", "image/gif"], ["photo.webp", "image/webp"]]) {
      await choose(alice, name, mime);
      dialog = alice.getByRole("dialog", { name: "发送图片？" });
      await expect(dialog).toContainText(name);
      await dialog.getByRole("button", { name: "发送图片", exact: true }).click();
      await expect(bob.getByRole("button", { name: "预览图片：" + name })).toBeVisible();
      await expect(alice.locator(".message").filter({ hasText: name })).toContainText("已送达 1 人");
    }
    await bob.getByRole("button", { name: "语音大厅", exact: true }).click();
    await choose(alice, "alpha.png", "image/png", { width: 2800, pad: 2_000_001 });
    dialog = alice.getByRole("dialog", { name: "图片需要压缩才能发送" });
    await expect(dialog).toContainText("2800 × 64");
    await dialog.getByRole("button", { name: "压缩并发送", exact: true }).click();
    const notification = bob.getByRole("complementary", { name: "消息通知" }).getByRole("button", { name: /Alice · 发送了一张图片/ });
    await notification.click();
    const received = bob.getByRole("button", { name: "预览图片：alpha.webp" });
    await expect(received).toBeVisible();
    const details = await received.getByRole("img").evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      const blob = await (await fetch(image.src)).blob();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      return { size: blob.size, type: blob.type, width: image.naturalWidth,
        alpha: ctx.getImageData(canvas.width - 1, canvas.height - 1, 1, 1).data[3] };
    });
    expect(details).toMatchObject({ width: 2560, type: "image/webp", alpha: 0 });
    expect(details.size).toBeLessThanOrEqual(2_000_000);
    await received.click();
    const preview = bob.getByRole("dialog", { name: "图片预览" });
    await expect(preview.getByRole("img")).toBeVisible();
    const previewUrl = await preview.getByRole("img").getAttribute("src");
    const downloaded = bob.waitForEvent("download");
    await preview.getByRole("link", { name: "保存图片" }).click();
    expect((await downloaded).suggestedFilename()).toBe("alpha.webp");
    await preview.getByRole("button", { name: "关闭弹窗" }).click();
    await expect.poll(() => bob.evaluate(url => fetch(url!).then(() => false, () => true), previewUrl)).toBe(true);
    expect(serverPosts).toEqual([]);
    const sent = await alice.evaluate(() => (window as unknown as { sentImages: { files: number; max: number; metadata: number } }).sentImages);
    expect(sent.files).toBeGreaterThanOrEqual(4);
    expect(sent.max).toBeLessThanOrEqual(12 * 1024 + 23);
    expect(sent.metadata).toBeLessThan(4000);
    const late = await join(browser, url, "Late");
    try { await expect(late.getByRole("button", { name: "预览图片：alpha.webp" })).toBeVisible(); }
    finally { await late.context().close(); }
    const thumbnailUrl = await received.getByRole("img").getAttribute("src");
    await bob.getByRole("button", { name: "离开房间", exact: true }).click();
    await expect.poll(() => bob.evaluate(url => fetch(url!).then(() => false, () => true), thumbnailUrl)).toBe(true);
  } finally { await bob.context().close(); }
});

test("sidebar shortcuts and live Opus caps preserve peers and Enhanced processing", async ({ page: alice, browser }) => {
  await alice.addInitScript(() => {
    const evidence = { peers: [] as RTCPeerConnection[], contexts: 0, worklets: 0, capture: 0, restarts: 0 };
    Object.defineProperty(window, "rateEvidence", { value: evidence });
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(settings?: RTCConfiguration) { super(settings); evidence.peers.push(this); }
      restartIce() { evidence.restarts++; super.restartIce(); }
    };
    window.AudioContext = class extends AudioContext {
      constructor(opts?: AudioContextOptions) { super(opts); evidence.contexts++; }
    };
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(context: BaseAudioContext, name: string, opts?: AudioWorkletNodeOptions) {
        super(context, name, opts);
        evidence.worklets++;
      }
    };
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => { evidence.capture++; return get(constraints); };
  });
  const url = await create(alice, "Audio cap test");
  const bob = await join(browser, url, "Bob");
  let carol: Page | undefined;
  const sample = () => alice.evaluate(() => {
    const { peers, ...counts } = (window as unknown as { rateEvidence: {
      peers: RTCPeerConnection[]; contexts: number; worklets: number; capture: number; restarts: number;
    } }).rateEvidence;
    const tracks = peers.map(peer => peer.getSenders().find(sender => sender.track?.kind === "audio"));
    return { ...counts, peers: peers.length, caps: tracks.map(sender => sender?.getParameters().encodings[0]?.maxBitrate),
      enabled: tracks[0]?.track?.enabled };
  });
  try {
    await expect(alice.getByText("已连接 1 人", { exact: true })).toBeVisible();
    await expect.poll(async () => (await sample()).enabled).toBe(true);
    await alice.getByRole("button", { name: "语音大厅", exact: true }).click();
    const card = alice.getByRole("region", { name: "当前房间" });
    await card.getByRole("button", { name: "静音麦克风" }).click();
    await expect(card.getByRole("button", { name: "开启麦克风" })).toHaveAttribute("aria-pressed", "true");
    expect((await sample()).enabled).toBe(false);
    await card.getByRole("button", { name: "静音扬声器" }).click();
    await expect(card.getByRole("button", { name: "恢复扬声器" })).toHaveAttribute("aria-pressed", "true");
    expect((await sample()).enabled).toBe(false);
    await card.getByRole("button", { name: "恢复扬声器" }).click();
    await expect(card.getByRole("button", { name: "静音扬声器" })).toHaveAttribute("aria-pressed", "false");
    await card.getByRole("button", { name: "开启麦克风" }).click();
    await expect.poll(async () => (await sample()).enabled).toBe(true);
    await card.getByRole("button", { name: "返回当前房间" }).click();
    await alice.getByRole("button", { name: "音频设置" }).click();
    await alice.getByRole("combobox", { name: "语音码率" }).selectOption("custom");
    const slider = alice.getByRole("slider", { name: "自定义音频码率上限" });
    await slider.press("Home");
    await expect.poll(async () => (await sample()).caps, { timeout: 1800 }).toEqual([16000]);
    await alice.getByLabel("音频处理模式").selectOption("enhanced");
    await expect(alice.getByText("增强降噪已运行")).toBeVisible({ timeout: 18000 });
    const enhanced = await sample();
    expect(enhanced).toMatchObject({ worklets: 1, contexts: 1, peers: 1, caps: [16000] });
    await slider.press("End");
    await expect.poll(async () => (await sample()).caps, { timeout: 1800 }).toEqual([64000]);
    expect(await sample()).toEqual({ ...enhanced, caps: [64000] });
    carol = await join(browser, url, "Carol");
    await expect.poll(async () => (await sample()).caps).toEqual([64000, 64000]);
    await card.getByRole("button", { name: "退出当前房间" }).click();
    await alice.getByRole("dialog", { name: "退出当前房间？" }).getByRole("button", { name: "退出当前房间" }).click();
    await expect(card).toHaveCount(0);
  } finally { await Promise.all([bob.context().close(), ...(carol ? [carol.context().close()] : [])]); }
});

test("image compression falls back to DOM image decoding and Canvas", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "createImageBitmap", { value: () => Promise.reject(new Error("bitmap unavailable")) });
    Object.defineProperty(window, "OffscreenCanvas", { value: class { getContext() { return null; } } });
  });
  await create(page, "Canvas fallback");
  await choose(page, "fallback.png", "image/png", { width: 2700 });
  const dialog = page.getByRole("dialog", { name: "图片需要压缩才能发送" });
  await dialog.getByRole("button", { name: "压缩并发送" }).click();
  const preview = page.getByRole("log").getByRole("img");
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(2560);
});

test("meeting tiles and chat use the viewport at desktop, tablet and phone sizes in both themes", async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.WebSocket;
    window.WebSocket = class extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!String(url).includes("/ws/rooms/")) return;
        let snapshot: { type: string; room: { id: string }; participants: { username: string; participantId: string; userId: string; muted: boolean }[] };
        this.addEventListener("message", event => {
          const data = JSON.parse(event.data);
          if (data.type === "room.snapshot") snapshot = data;
        });
        Object.defineProperty(window, "fillMeeting", { value: (count: number) => {
          const members = Array.from({ length: count - 1 }, (_, i) => ({
            userId: "fixture-" + i, participantId: snapshot.room.id + ":fixture-" + i, muted: i % 2 === 0,
            username: i === 4 ? "LongNickname".repeat(2) : "Member " + i,
          }));
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ ...snapshot, participants: [snapshot.participants[0], ...members] }) }));
        } });
      }
    };
  });
  await create(page, "Meeting layout");
  const input = page.getByRole("textbox", { name: "聊天消息" });
  for (let i = 0; i < 28; i++) {
    await input.fill("Message " + i + " · " + "Room layout stays readable. ".repeat(8));
    await input.press("Enter");
  }
  for (const count of [1, 2, 4, 6, 10, 20]) {
    await page.evaluate(count => (window as unknown as { fillMeeting(value: number): void }).fillMeeting(count), count);
    await expect(page.locator(".member-card")).toHaveCount(count);
    expect(await page.locator(".member-card").evaluateAll(tiles => tiles.every(tile => tile.getBoundingClientRect().width <= 220))).toBe(true);
  }
  for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080], [1024, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      const sizing = await page.evaluate(() => {
        const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
        const stage = get(".stage").getBoundingClientRect();
        const chat = get(".chat").getBoundingClientRect();
        const log = get(".chat-log");
        const grid = get(".member-grid");
        return {
          stage: { width: stage.width, top: stage.top, bottom: stage.bottom }, chat: { left: chat.left, top: chat.top, bottom: chat.bottom, width: chat.width },
          log: log.clientHeight, logScroll: log.scrollHeight, gridWidth: grid.clientWidth, gridOverflow: grid.scrollWidth,
          composer: get(".composer").getBoundingClientRect().bottom,
          rootWidth: document.documentElement.scrollWidth, rootHeight: document.documentElement.scrollHeight,
          tiles: [...document.querySelectorAll(".member-card")].map(tile => {
            const { width, height } = tile.getBoundingClientRect(); return { width, height };
          }),
        };
      });
      expect(sizing.rootWidth).toBeLessThanOrEqual(width);
      expect(sizing.gridOverflow).toBeLessThanOrEqual(sizing.gridWidth);
      expect(sizing.logScroll).toBeGreaterThan(sizing.log);
      expect(Math.abs(sizing.chat.bottom - sizing.composer)).toBeLessThan(3);
      expect(sizing.tiles.every(tile => tile.width <= 220 && tile.height >= 120 && tile.height <= 180)).toBe(true);
      if (width > 810) {
        expect(sizing.stage.width).toBeGreaterThan(sizing.chat.width);
        expect(Math.abs(sizing.stage.bottom - sizing.chat.bottom)).toBeLessThan(2);
        expect(sizing.rootHeight).toBeLessThanOrEqual(height + 1);
        if (height > 1000) expect(sizing.log).toBeGreaterThan(530);
      } else {
        expect(sizing.stage.bottom).toBeLessThan(sizing.chat.top);
        expect(Math.abs(sizing.stage.width - sizing.chat.width)).toBeLessThan(2);
      }
    }
  }
});
