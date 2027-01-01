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

async function choose(page: Page, name: string, mime: string, options: { width?: number; pad?: number; meme?: boolean } = {}) {
  await page.evaluate(async ({ name, mime, options }) => {
    const canvas = document.createElement("canvas");
    canvas.width = options.width ?? 80;
    canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#26a269";
    ctx.fillRect(0, 0, 30, 30);
    let blob: Blob;
    if (mime === "image/svg+xml") blob = new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], { type: mime });
    else if (mime === "video/webm") {
      const stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      const parts: Blob[] = [];
      blob = await new Promise<Blob>(resolve => {
        recorder.ondataavailable = event => parts.push(event.data);
        recorder.onstop = () => resolve(new Blob(parts, { type: mime }));
        recorder.start();
        const timer = window.setInterval(() => ctx.fillRect(0, 0, 40, 40), 80);
        setTimeout(() => { clearInterval(timer); recorder.stop(); }, 650);
      });
      stream.getTracks().forEach(track => track.stop());
    }
    else if (mime === "image/gif") blob = new Blob([Uint8Array.from([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0,
      255, 0, 0, 0, 0, 0, 33, 249, 4, 0, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59])], { type: mime });
    else blob = await new Promise(resolve => canvas.toBlob(value => resolve(value!), mime, .85));
    const label = options.meme ? "添加自定义 Emoji" : "选择图片或视频";
    const input = document.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${label}"]`)!;
    const data = new DataTransfer();
    const padding = Math.max(0, (options.pad ?? 0) - blob.size);
    data.items.add(new File([blob, new Uint8Array(padding)], name, { type: mime }));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { name, mime, options });
}

async function paste(page: Page, names: string[], text = "") {
  await page.getByRole("textbox", { name: "聊天消息" }).evaluate(async (input, { names, text }) => {
    const data = new DataTransfer();
    if (text) data.setData("text/plain", text);
    for (const [index, name] of names.entries()) {
      const canvas = document.createElement("canvas");
      canvas.width = 50 + index;
      canvas.height = 45;
      canvas.getContext("2d")!.fillRect(1, 1, 15, 10);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), "image/png"));
      data.items.add(new File([blob], name, { type: "image/png" }));
    }
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, { names, text });
}

async function chooseOriginal(page: Page, meme = false) {
  const dialog = page.getByRole("dialog", { name: meme ? "保存为我的 Meme" : "选择图片质量" });
  const compression = dialog.getByRole("checkbox", { name: "压缩附件" });
  await expect(compression).toBeChecked();
  await compression.uncheck();
  await dialog.getByRole("button", { name: meme ? "保存原图" : "使用原图", exact: true }).click();
}

test("emoji tabs, flat grid, multilingual search, keyboard, selection and P2P Unicode history", async ({ page: alice, browser }) => {
  const url = await create(alice, "Emoji test");
  const bob = await join(browser, url, "Bob");
  try {
    await expect(alice.getByText("已连接 1 人", { exact: true })).toBeVisible();
    const input = alice.getByRole("textbox", { name: "聊天消息" });
    await input.fill("AreplaceB");
    await input.evaluate(element => {
      const range = document.createRange();
      range.setStart(element.firstChild!, 1);
      range.setEnd(element.firstChild!, 8);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    const trigger = alice.getByRole("button", { name: "Emoji", exact: true });
    await trigger.click();
    const picker = alice.getByRole("region", { name: "Emoji", exact: true });
    const tabs = picker.locator(".emoji-tabs").getByRole("button");
    await expect(tabs).toHaveCount(3);
    expect(await tabs.allTextContents()).toEqual(["", "", ""]);
    await tabs.first().focus();
    await expect(picker.getByRole("tooltip", { name: "最近使用" })).toBeVisible();
    await expect(picker.locator(".emoji-grid")).toHaveCount(1);
    await expect(picker.locator(".emoji-categories")).toHaveCount(0);
    await expect(picker.getByRole("button", { name: "猫", exact: true })).toBeVisible();
    const search = picker.getByRole("searchbox");
    await search.fill("ラーメン");
    await expect(picker.getByRole("button", { name: "拉面", exact: true })).toBeVisible();
    await search.fill("heart");
    await search.press("ArrowDown");
    await alice.keyboard.press("Enter");
    await expect(input).toHaveText("A❤️B");
    await picker.getByRole("button", { name: "爱心 喜欢", exact: true }).click();
    await expect(input).toHaveText("A❤️😍B");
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
  test.setTimeout(120_000);
  await alice.addInitScript(() => {
    const sent = { files: 0, max: 0, metadata: 0 };
    Object.defineProperty(window, "sentImages", { value: sent });
    const original = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data: Parameters<RTCDataChannel["send"]>[0]) {
      if (this.label === "meshchat-files" && data instanceof ArrayBuffer) {
        sent.files++;
        sent.max = Math.max(sent.max, data.byteLength);
      }
      if (this.label === "meshchat-chat" && typeof data === "string" && JSON.parse(data).message?.type === "rich") {
        sent.metadata = Math.max(sent.metadata, data.length);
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
    await choose(alice, "over.png", "image/png", { pad: 128_000_001 });
    await expect(alice.getByRole("alert").filter({ hasText: "原始图片不能超过" })).toBeVisible();
    await choose(alice, "large.gif", "image/gif", { pad: 2_000_001 });
    let dialog = alice.getByRole("dialog", { name: "选择图片质量" });
    await expect(dialog).toContainText("使用原图可保留动画");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(bob.getByRole("log").getByRole("img")).toHaveCount(0);

    await choose(alice, "original.gif", "image/gif", { pad: 17_000_001 });
    await chooseOriginal(alice);
    await alice.getByRole("button", { name: "发送消息" }).click();
    const original = bob.getByRole("button", { name: "预览图片：original.gif" }).getByRole("img");
    await expect(original).toBeVisible({ timeout: 45_000 });
    expect(await original.evaluate(async (image: HTMLImageElement) => {
      const blob = await (await fetch(image.src)).blob();
      return [blob.type, blob.size];
    })).toEqual(["image/gif", 17_000_001]);
    await choose(alice, "room-clip.webm", "video/webm");
    await chooseOriginal(alice);
    await alice.getByRole("button", { name: "发送消息" }).click();
    const receivedVideo = bob.locator("video.chat-video");
    await expect(receivedVideo).toBeVisible();
    await expect.poll(() => receivedVideo.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(80);
    await expect(alice.locator(".footer-network")).toContainText(/上行\s+\d/);
    await expect(alice.locator(".mesh-bandwidth")).toContainText(/(?:Mbps|Kbps)/);
    await choose(alice, "compressed.webm", "video/webm", { pad: 1_000_000 });
    await expect(dialog.getByRole("checkbox", { name: "压缩附件" })).toBeChecked();
    await dialog.getByRole("button", { name: "压缩并插入", exact: true }).click();
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await alice.getByRole("button", { name: "发送消息" }).click();
    const compressed = bob.locator(".chat-image").filter({ hasText: "compressed.webm" }).locator("video");
    await expect(compressed).toBeVisible();
    expect(await compressed.evaluate(async (video: HTMLVideoElement) => (await (await fetch(video.src)).blob()).size)).toBeLessThan(1_000_000);

    for (const [name, mime] of [["photo.jpg", "image/jpeg"], ["animated.gif", "image/gif"], ["photo.webp", "image/webp"]]) {
      await choose(alice, name, mime);
      await chooseOriginal(alice);
      await expect(alice.locator(".composer-picture img")).toHaveAttribute("alt", name);
      await expect(bob.getByRole("button", { name: "预览图片：" + name })).toHaveCount(0);
      await alice.getByRole("button", { name: "发送消息" }).click();
      await expect(bob.getByRole("button", { name: "预览图片：" + name })).toBeVisible();
      await expect(alice.locator(".message").filter({ hasText: name })).toContainText("已送达 1 人");
    }
    await bob.getByRole("button", { name: "语音大厅", exact: true }).click();
    await choose(alice, "alpha.png", "image/png", { width: 2800, pad: 2_000_001 });
    dialog = alice.getByRole("dialog", { name: "选择图片质量" });
    await expect(dialog).toContainText("2800 × 64");
    await dialog.getByRole("button", { name: "压缩并插入", exact: true }).click();
    await alice.getByRole("button", { name: "发送消息" }).click();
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
    expect(sent.metadata).toBeLessThan(1000);
    const late = await join(browser, url, "Late");
    try { await expect(late.getByRole("button", { name: "预览图片：alpha.webp" })).toBeVisible(); }
    finally { await late.context().close(); }
    const thumbnailUrl = await received.getByRole("img").getAttribute("src");
    await bob.getByRole("button", { name: "离开房间", exact: true }).click();
    await expect.poll(() => bob.evaluate(url => fetch(url!).then(() => false, () => true), thumbnailUrl)).toBe(true);
  } finally { await bob.context().close(); }
});

test("saves adjustable history and footer network preferences while a room stays connected", async ({ page }) => {
  await create(page, "Network preferences");
  await expect(page.locator(".footer-network")).toBeVisible();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "网络", exact: true }).click();
  await expect(page.getByLabel("网速采样间隔")).toHaveValue("3");
  await page.getByLabel("网速采样间隔").fill("0.5");
  await page.getByRole("switch", { name: "在底部显示实时上下行" }).uncheck();
  await page.getByRole("button", { name: "隐私", exact: true }).click();
  await page.getByLabel("历史消息条数上限").fill("42");
  await page.getByLabel("历史附件预算").selectOption("manual");
  await page.getByLabel("历史附件上限（MB）").fill("64");
  await page.getByRole("button", { name: "保存设置" }).click();
  await expect(page.getByText("设置已保存。", { exact: true })).toBeVisible();
  await expect(page.locator(".footer-network")).toHaveCount(0);
  const settings = await page.evaluate(() => JSON.parse(localStorage.getItem("meshchat.settings.v1")!));
  expect(settings).toMatchObject({ historyMessageLimit: 42, historyBudgetMB: 64, showNetworkRates: false, networkIntervalMs: 500 });
  await expect(page.getByRole("region", { name: "当前房间" })).toContainText("Network preferences");
});

test("a received photo is saved locally, deduplicated, then shared again inside a mixed draft", async ({ page: alice, browser }) => {
  const url = await create(alice, "Meme exchange");
  const bob = await join(browser, url, "Bob");
  try {
    await expect(alice.getByText("已连接 1 人", { exact: true })).toBeVisible();
    await choose(alice, "wide.png", "image/png", { width: 300 });
    await chooseOriginal(alice);
    await expect(alice.locator(".composer-picture")).toHaveCount(1);
    await alice.getByRole("button", { name: "发送消息" }).click();
    const source = bob.getByRole("button", { name: "预览图片：wide.png" });
    await expect(source).toBeVisible();
    const thumb = source.getByRole("img");
    const original = await thumb.getAttribute("src");
    const requests: string[] = [];
    const observe = (request: import("@playwright/test").Request) => { if (/^https?:/.test(request.url())) requests.push(request.url()); };
    bob.on("request", observe);
    const makeMeme = bob.getByRole("dialog", { name: "保存为我的 Meme", exact: true });
    await source.hover();
    await bob.getByRole("log").getByRole("button", { name: "保存为我的 Meme" }).click();
    await expect(makeMeme).toContainText("128 像素");
    await makeMeme.getByLabel("Meme 名称").fill("Local sticker");
    await makeMeme.getByRole("button", { name: "压缩并保存" }).click();
    await expect(bob.getByText("已保存到我的 Meme。")).toBeVisible();
    await expect(thumb).toHaveAttribute("src", original!);
    expect(await thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(300);
    await source.click();
    const preview = bob.getByRole("dialog", { name: "图片预览" });
    await preview.getByRole("button", { name: "保存为我的 Meme" }).click();
    await makeMeme.getByRole("button", { name: "压缩并保存" }).click();
    await expect(bob.getByText("这张图片已在 Meme 库中。")).toBeVisible();
    await preview.getByRole("button", { name: "关闭弹窗" }).click();
    bob.off("request", observe);
    expect(requests).toEqual([]);

    await bob.reload();
    await expect(bob.getByText("信令已连接", { exact: true })).toBeVisible();
    const editor = bob.getByRole("textbox", { name: "聊天消息" });
    await editor.fill("begin end");
    await editor.press("Home");
    for (let step = 0; step < 6; step++) await editor.press("ArrowRight");
    const trigger = bob.getByRole("button", { name: "Emoji", exact: true });
    const picker = bob.getByRole("region", { name: "Emoji", exact: true });
    await trigger.click();
    await picker.getByRole("button", { name: "笑哭 哈哈", exact: true }).click();
    await picker.getByRole("button", { name: "最近使用" }).click();
    const recent = picker.getByRole("group", { name: "最近使用" }).getByRole("button");
    expect(await recent.evaluateAll(items => items.map(item => item.getAttribute("aria-label")))).toEqual(["笑哭 哈哈", "Local sticker"]);
    const geometry = await recent.evaluateAll(items => items.map(item => [item.clientWidth, item.clientHeight]));
    expect(geometry[0]).toEqual(geometry[1]);
    await picker.getByRole("button", { name: "自定义 Meme" }).click();
    await picker.getByRole("button", { name: "Local sticker" }).click();
    await expect(editor.locator(".composer-picture-inline")).toHaveCount(1);
    await editor.press("End");
    await paste(bob, ["paste-one.png", "paste-two.png"], " tail");
    await chooseOriginal(bob);
    await expect(editor.locator(".composer-picture-block")).toHaveCount(2);
    await paste(bob, [], " final");
    await expect(editor).toContainText("final");
    const removed = editor.getByRole("button", { name: "移除图片：paste-two.png" });
    const temporary = await editor.getByRole("img", { name: "paste-two.png" }).getAttribute("src");
    await removed.focus();
    await bob.keyboard.press("Delete");
    await expect(removed).toHaveCount(0);
    expect(await bob.evaluate(url => fetch(url!).then(() => false, () => true), temporary)).toBe(true);
    await paste(bob, ["paste-three.png"]);
    await chooseOriginal(bob);
    await expect(editor.locator(".composer-picture-block")).toHaveCount(2);
    await editor.dispatchEvent("compositionstart", { data: "語" });
    await editor.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, keyCode: 229 });
    await expect(alice.getByRole("log").getByText(/begin.*end/)).toHaveCount(0);
    await editor.dispatchEvent("compositionend", { data: "語" });
    await bob.getByRole("button", { name: "发送消息" }).click();
    const mixed = alice.locator(".message").filter({ hasText: "begin 😂" });
    await expect(mixed.getByRole("img")).toHaveCount(3);
    expect(await mixed.locator(".message-body").evaluate(element => [...element.childNodes].map(child =>
      child.nodeType === Node.TEXT_NODE ? child.textContent : (child as Element).querySelector("button")?.getAttribute("aria-label"))))
      .toEqual(["begin 😂", "预览图片：Local sticker.webp", "end tail", "预览图片：paste-one.png", "预览图片：paste-three.png", " final"]);
    await expect(bob.locator(".message").filter({ hasText: "begin 😂" })).toContainText("已送达 1 人");
    await mixed.locator(".chat-image-inline").hover();
    await mixed.locator(".chat-image-inline").getByRole("button", { name: "保存为我的 Meme" }).click();
    const inlineSave = alice.getByRole("dialog", { name: "保存为我的 Meme", exact: true });
    await expect(inlineSave).toBeVisible();
    await chooseOriginal(alice, true);
    await expect(alice.getByText("已保存到我的 Meme。")).toBeVisible();

    await trigger.click();
    await picker.getByRole("button", { name: "管理 Meme" }).click();
    await picker.getByRole("button", { name: "编辑 Meme 名称" }).click();
    const rename = bob.getByRole("dialog", { name: "编辑 Meme 名称" });
    await rename.getByLabel("Meme 名称").fill("Renamed sticker");
    await rename.getByRole("button", { name: "保存", exact: true }).click();
    await expect(picker.getByText("Renamed sticker", { exact: true })).toBeVisible();
    await picker.getByRole("button", { name: "删除自定义 Emoji" }).click();
    await expect(picker.getByText("Renamed sticker", { exact: true })).toHaveCount(0);
    await picker.getByRole("button", { name: "最近使用" }).click();
    await expect(recent).toHaveCount(1);
    await expect(recent.first()).toHaveAccessibleName("笑哭 哈哈");
  } finally { await bob.context().close(); }
});

test("custom meme uploads confirm oversized GIF conversion and enforce the IndexedDB limit", async ({ page }) => {
  await create(page, "Meme limits");
  const trigger = page.getByRole("button", { name: "Emoji", exact: true });
  await trigger.click();
  await page.getByRole("button", { name: "自定义 Meme" }).click();
  await choose(page, "loop.gif", "image/gif", { pad: 129_000, meme: true });
  const save = page.getByRole("dialog", { name: "保存为我的 Meme", exact: true });
  await expect(save).toContainText("GIF 动画将丢失");
  await save.getByRole("button", { name: "取消" }).click();
  await expect(page.getByText("还没有自定义 Meme。")).toBeVisible();
  await choose(page, "loop.gif", "image/gif", { pad: 129_000, meme: true });
  await chooseOriginal(page, true);
  await expect(page.getByRole("button", { name: "loop", exact: true })).toBeVisible();
  const stored = await page.evaluate(() => new Promise<{ count: number; type: string }>((resolve, reject) => {
    const request = indexedDB.open("meshchat.emoji", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("memes", "readwrite");
      const store = tx.objectStore("memes");
      const query = store.getAll();
      query.onsuccess = () => {
        const [first] = query.result;
        for (let i = 1; i < 40; i++) store.put({ ...first, id: crypto.randomUUID(), name: "Fixture " + i, digest: String(i) });
        localStorage.setItem("meshchat.recentEmoji.v1", JSON.stringify([
          { type: "custom", customEmojiId: first.id, usageCount: 1, lastUsedAt: 1 },
          { type: "custom", customEmojiId: crypto.randomUUID(), usageCount: 20, lastUsedAt: 2 },
        ]));
        tx.oncomplete = () => { db.close(); resolve({ count: query.result.length, type: first.blob.type }); };
      };
      tx.onabort = () => reject(tx.error);
    };
  }));
  expect(stored).toEqual({ count: 1, type: "image/gif" });
  await choose(page, "extra.png", "image/png", { meme: true });
  await expect(save.getByRole("alert")).toContainText("已达 40 个");
  await save.getByRole("button", { name: "取消" }).click();
  await page.reload();
  await expect(page.getByText("信令已连接", { exact: true })).toBeVisible();
  await trigger.click();
  await page.getByRole("button", { name: "最近使用" }).click();
  await expect(page.getByRole("group", { name: "最近使用" }).getByRole("button")).toHaveCount(1);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("meshchat.recentEmoji.v1")!).length)).toBe(1);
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
    return {
      lifecycle: { ...counts, peers: peers.length, enabled: tracks[0]?.track?.enabled },
      caps: tracks.map(sender => sender?.getParameters().encodings[0]?.maxBitrate),
    };
  });
  try {
    await expect(alice.getByText("已连接 1 人", { exact: true })).toBeVisible();
    await expect.poll(async () => (await sample()).lifecycle.enabled).toBe(true);
    await alice.getByRole("button", { name: "语音大厅", exact: true }).click();
    const card = alice.getByRole("region", { name: "当前房间" });
    const controls = card.getByRole("button");
    await expect(controls).toHaveCount(4);
    expect(await controls.allTextContents()).toEqual(["", "", "", ""]);
    await controls.first().focus();
    await expect(card.getByRole("tooltip", { name: "返回当前房间" })).toBeVisible();
    await card.getByRole("button", { name: "静音麦克风" }).click();
    await expect(card.getByRole("button", { name: "开启麦克风" })).toHaveAttribute("aria-pressed", "true");
    expect((await sample()).lifecycle.enabled).toBe(false);
    await card.getByRole("button", { name: "静音扬声器" }).click();
    await expect(card.getByRole("button", { name: "恢复扬声器" })).toHaveAttribute("aria-pressed", "true");
    expect((await sample()).lifecycle.enabled).toBe(false);
    await card.getByRole("button", { name: "恢复扬声器" }).click();
    await expect(card.getByRole("button", { name: "静音扬声器" })).toHaveAttribute("aria-pressed", "false");
    await card.getByRole("button", { name: "开启麦克风" }).click();
    await expect.poll(async () => (await sample()).lifecycle.enabled).toBe(true);
    await card.getByRole("button", { name: "返回当前房间" }).click();
    const beforeGain = (await sample()).lifecycle;
    await alice.getByRole("button", { name: "成员详情 Bob" }).click();
    const gain = alice.getByRole("combobox", { name: "成员增益" });
    await expect(gain).toHaveValue("inherit");
    await gain.selectOption("manual");
    const memberVolume = alice.getByRole("slider", { name: /成员音量/ });
    await memberVolume.press("End");
    await expect(memberVolume).toHaveValue("300");
    await gain.selectOption("auto");
    await expect(memberVolume).toHaveCount(0);
    await gain.selectOption("inherit");
    await alice.getByRole("button", { name: "关闭弹窗" }).click();
    expect((await sample()).lifecycle).toEqual(beforeGain);
    await alice.getByRole("button", { name: "音频设置" }).click();
    await alice.getByRole("combobox", { name: "输入音量" }).selectOption("auto");
    await alice.getByRole("slider", { name: /输出音量/ }).press("End");
    await alice.getByRole("button", { name: "保存设置" }).click();
    await expect(alice.getByText("设置已保存。", { exact: true })).toBeVisible();
    expect((await sample()).lifecycle).toEqual(beforeGain);
    const slider = alice.getByRole("slider", { name: "最大音频码率上限" });
    await expect(slider).toHaveValue("32");
    await alice.getByRole("combobox", { name: "语音码率" }).selectOption("manual");
    await slider.press("Home");
    await expect.poll(async () => (await sample()).caps, { timeout: 1800 }).toEqual([8000]);
    await alice.getByLabel("音频处理模式").selectOption("enhanced");
    await expect(alice.getByText("增强降噪已运行")).toBeVisible({ timeout: 18000 });
    const enhanced = await sample();
    expect(enhanced).toMatchObject({ lifecycle: { worklets: 1, contexts: 1, peers: 1 }, caps: [8000] });
    await slider.press("End");
    await expect.poll(async () => (await sample()).caps, { timeout: 1800 }).toEqual([128000]);
    expect(await sample()).toEqual({ ...enhanced, caps: [128000] });
    carol = await join(browser, url, "Carol");
    await expect.poll(async () => (await sample()).caps).toEqual([128000, 128000]);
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
  const dialog = page.getByRole("dialog", { name: "选择图片质量" });
  await dialog.getByRole("button", { name: "压缩并插入" }).click();
  await page.getByRole("button", { name: "发送消息" }).click();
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
  const header = page.locator(".room-heading");
  await expect(header.getByRole("heading", { name: "Meeting layout" })).toHaveCSS("font-size", /^(19\.2|2[0-4](\.\d+)?)px$/);
  await expect(header.getByText("信令已连接")).toHaveCount(0);
  await expect(page.locator(".stage .panel-head").getByText("信令已连接")).toBeVisible();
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
  for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080], [1024, 768], [768, 1024], [390, 844], [360, 740]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"] as const) {
      const toggle = page.getByRole("button", { name: "深色模式" });
      if ((await toggle.getAttribute("aria-pressed")) !== String(colorScheme === "dark")) await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      if (width <= 810) await expect.poll(() => page.locator(".room-chat-content").evaluate(content =>
        Math.round(content.getBoundingClientRect().top))).toBeGreaterThanOrEqual(height - 1);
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
      const minTileHeight = sizing.stage.width <= 430 ? 94 : 120;
      expect(sizing.tiles.every(tile => tile.width <= 220 && tile.height >= minTileHeight && tile.height <= 180)).toBe(true);
      if (width > 810) {
        expect(sizing.stage.width).toBeGreaterThan(sizing.chat.width);
        expect(Math.abs(sizing.stage.bottom - sizing.chat.bottom)).toBeLessThan(2);
        expect(sizing.rootHeight).toBeLessThanOrEqual(height + 1);
        if (height > 1000) expect(sizing.log).toBeGreaterThan(530);
      } else {
        expect(sizing.stage.bottom).toBeLessThan(sizing.chat.top);
        expect(sizing.stage.bottom - sizing.stage.top).toBeGreaterThan(height * 0.35);
        expect(sizing.chat.width).toBeGreaterThanOrEqual(sizing.stage.width);
        await expect(page.getByRole("button", { name: "展开聊天抽屉" })).toHaveAttribute("aria-expanded", "false");
        await expect(page.getByRole("log", { name: "聊天记录" })).toHaveCount(0);
      }
    }
  }
});
