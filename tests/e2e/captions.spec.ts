import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium, expect, test } from '@playwright/test'

const speech = fileURLToPath(new URL('../audio/speech.wav', import.meta.url))
const assets = ['en-ru-uk.tzf.gz', 'silero_vad.onnx.gz', 'tinyasr.wasm', 'tinyasr-mt.wasm']

function speechBrowser(file = speech) {
  return chromium.launch({ args: [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--use-file-for-fake-audio-capture=' + file,
  ] })
}

for (const mode of ['single', 'multi', 'auto']) {
test(`local and remote speech produce independent captions with TinyASR (${mode})`, async ({ baseURL }) => {
  test.skip(!assets.every(file => existsSync(new URL('../../public/tinyasr/' + file, import.meta.url))), 'Requires local TinyASR assets')
  test.skip(mode === 'auto' && !existsSync(new URL('../../public/tinyasr/tinylid.bin.gz', import.meta.url)), 'Requires the TinyASR detector')
  test.setTimeout(120_000)
  const browser = await speechBrowser()
  try {
    const context = await browser.newContext({ baseURL, locale: 'zh-CN', permissions: ['microphone'] })
    await context.addInitScript(threads => {
      const Original = window.Worker
      window.Worker = class extends Original {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options)
          if (!String(url).includes('asr.worker')) return
          const post = this.postMessage.bind(this)
          this.postMessage = ((message: { type?: string; lang?: string }, options?: StructuredSerializeOptions) => {
            if (message.type === 'audio') {
              const data = document.documentElement.dataset
              data.asrChunks = String(Number(data.asrChunks ?? 0) + 1)
            }
            if (message.type === 'start') document.documentElement.dataset.asrLanguage = message.lang
            post(message, options)
          }) as Worker['postMessage']
          this.addEventListener('message', event => {
            if (event.data?.type === 'ready') document.documentElement.dataset.asrThreads = String(event.data.threads)
          })
        }
      }
      localStorage.setItem('meshchat.settings.v1', JSON.stringify({
        asrLang: threads === 'auto' ? 'auto' : 'en',
        asrThreads: threads === 'multi' ? 'multi' : 'single',
      }))
    }, mode)
    const page = await context.newPage()
    await page.goto('/')
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
    await page.getByRole('button', { name: '创建房间', exact: true }).click()
    await page.getByLabel('房间名称').fill('Captions test')
    await page.getByLabel('房间内昵称').fill('Alice')
    await page.getByRole('dialog').getByRole('button', { name: '创建房间', exact: true }).click()
    await page.getByRole('button', { name: '实时字幕', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-asr-threads', mode === 'multi' ? /^[2-4]$/ : '1', { timeout: 45_000 })
    const overlay = page.getByRole('region', { name: '实时字幕' })
    const self = overlay.locator('.caption-line').filter({ has: page.getByText('我', { exact: true }) })
    await expect(self.first().locator('p')).toHaveText(/\S/, { timeout: 40_000 })
    await expect(page.locator('html')).toHaveAttribute('data-asr-language', 'en')
    await page.getByRole('button', { name: '静音', exact: true }).click()
    const resume = page.getByRole('button', { name: '开启麦克风', exact: true })
    await expect(resume).toBeVisible()
    const chunks = Number(await page.locator('html').getAttribute('data-asr-chunks'))
    // The worklet posts every ~40 ms while capturing.
    await page.waitForTimeout(250)
    await expect(page.locator('html')).toHaveAttribute('data-asr-chunks', String(chunks))
    await resume.click()
    await expect.poll(async () => Number(await page.locator('html').getAttribute('data-asr-chunks'))).toBeGreaterThan(chunks)

    const guestContext = await browser.newContext({ baseURL, locale: 'zh-CN', permissions: ['microphone'] })
    const guest = await guestContext.newPage()
    await guest.goto(page.url())
    await guest.getByLabel('房间内昵称').fill('Bob')
    await guest.getByRole('dialog').getByRole('button', { name: '加入房间', exact: true }).click()
    await expect(overlay.locator('.caption-line').filter({ has: page.getByText('Bob', { exact: true }) }).first().locator('p'))
      .toHaveText(/\S/, { timeout: 40_000 })
    await expect(self.first()).toBeVisible()
    await page.getByRole('button', { name: '语音大厅', exact: true }).click()
    await expect(overlay).toBeVisible()
    await overlay.getByRole('button', { name: '最小化字幕' }).click()
    await page.getByRole('button', { name: '显示实时字幕' }).click()
    await expect(overlay).toBeVisible()
  } finally {
    await browser.close()
  }
})
}

test('room captions start off and support bounded resizing and a collapsible drawer across routes', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('meshchat.settings.v1', JSON.stringify({ liveCaptionsEnabled: true })))
  await page.route('**/tinyasr/**', route => route.abort())
  await page.goto('/')
  await page.getByRole('button', { name: '创建房间', exact: true }).click()
  await page.getByLabel('房间名称').fill('Caption controls')
  await page.getByLabel('房间内昵称').fill('Alice')
  await page.getByRole('dialog').getByRole('button', { name: '创建房间', exact: true }).click()

  const toggle = page.getByRole('button', { name: '实时字幕', exact: true })
  const panel = page.getByRole('region', { name: '实时字幕' })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(panel).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')

  const resize = panel.getByRole('button', { name: '调整字幕框大小' })
  const start = (await resize.boundingBox())!
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(0, 0, { steps: 3 })
  await page.mouse.up()
  expect(await panel.boundingBox()).toMatchObject({ width: 260, height: 150 })
  await resize.press('ArrowRight')
  expect((await panel.boundingBox())?.width).toBe(276)
  await page.setViewportSize({ width: 900, height: 700 })
  const resizedViewport = (await panel.boundingBox())!
  expect(resizedViewport.x + resizedViewport.width).toBeLessThanOrEqual(892)
  expect(resizedViewport.y + resizedViewport.height).toBeLessThanOrEqual(692)

  await panel.getByRole('button', { name: '切换为侧边字幕' }).click()
  const handle = page.getByRole('button', { name: '收起字幕抽屉' })
  await expect(handle).toHaveAttribute('aria-expanded', 'true')
  const grip = (await handle.boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2 + 85, grip.y + grip.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(panel).toHaveCount(0)
  const show = page.getByRole('button', { name: '显示实时字幕' })
  await expect(show).toBeVisible()
  await expect.poll(async () => {
    const remaining = await show.evaluate(button => window.innerWidth - button.getBoundingClientRect().right)
    return Math.round(remaining)
  }).toBeLessThanOrEqual(20)
  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  const closedGrip = (await show.boundingBox())!
  const x = Math.round(closedGrip.x + closedGrip.width / 2)
  const y = Math.round(closedGrip.y + closedGrip.height / 2)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 95, y }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await touch.detach()
  await expect(handle).toHaveAttribute('aria-expanded', 'true')
  await panel.getByRole('button', { name: '字幕设置' }).click()
  await expect(page).toHaveURL(/\/settings\/captions$/)
  await expect(panel).toBeVisible()
  await expect(toggle).toHaveCount(0)
  await expect(page.getByRole('button', { name: '开始字幕测试' })).toBeVisible()
  await handle.click()
  await expect(panel).toHaveCount(0)
  await page.goBack()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: '显示实时字幕' })).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('button', { name: '显示实时字幕' })).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(panel).toHaveCount(0)
})

test('settings downloads only the selected model, previews speech and clears the local copy', async ({ baseURL }) => {
  test.skip(!assets.every(file => existsSync(new URL('../../public/tinyasr/' + file, import.meta.url))), 'Requires local TinyASR assets')
  const browser = await speechBrowser()
  try {
    const page = await browser.newPage({ baseURL, locale: 'zh-CN', permissions: ['microphone'] })
    const requested: string[] = []
    page.on('request', request => { if (request.url().includes('.tzf.gz')) requested.push(request.url()) })
    await page.goto('/settings/captions')
    await page.getByLabel('识别语言').selectOption('en')
    const english = page.getByRole('listitem').filter({ hasText: 'English' })
    await expect(english).toContainText('已下载 · 本地占用 31.9 MiB', { timeout: 25_000 })
    expect(requested).toEqual([new URL('/tinyasr/en-ru-uk.tzf.gz.bin', baseURL).href])
    await page.getByRole('button', { name: '开始字幕测试' }).click()
    await expect(page.locator('[data-caption-transcript]')).toContainText(/[a-z]{2,}/i, { timeout: 40_000 })
    await page.getByRole('button', { name: '停止字幕测试' }).click()
    await page.getByRole('button', { name: '清理模型：English' }).click()
    await expect(english).toContainText('未下载')
    await page.reload()
    await expect(english).toContainText('未下载')
  } finally { await browser.close() }
})

test('docks captions, paginates the local transcript and clears it from settings', async ({ page }) => {
  await page.route('**/tinyasr/**', route => route.abort())
  await page.goto('/')
  await page.getByRole('button', { name: '创建房间', exact: true }).click()
  await page.getByLabel('房间名称').fill('Caption timeline')
  await page.getByLabel('房间内昵称').fill('Alice')
  await page.getByRole('dialog').getByRole('button', { name: '创建房间', exact: true }).click()
  await expect(page).toHaveURL(/\/room\//)
  const roomId = new URL(page.url()).pathname.split('/').at(-1)!
  await page.evaluate(async id => {
    const modulePath = '/src/client/state/captionHistory.ts'
    const { saveParagraph } = await import(modulePath)
    for (let i = 1; i <= 49; i++) await saveParagraph({
      roomId: id, speakerId: 'fixture', id: String(i), name: 'Bob', final: 'Saved sentence ' + i, partial: '', createdAt: i,
    })
  }, roomId)
  await page.getByRole('button', { name: '实时字幕', exact: true }).click()
  await page.getByRole('button', { name: '将字幕移到聊天栏' }).click()
  const transcript = page.getByRole('log', { name: '字幕记录' })
  await expect(transcript.locator('.caption-line')).toHaveCount(35)
  await expect(transcript.getByText('Saved sentence 49', { exact: true })).toBeVisible()
  await transcript.evaluate(element => { element.scrollTop = 0 })
  await expect(transcript.getByText('Saved sentence 1', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '文字聊天' }).click()
  await expect(page.getByRole('log', { name: '聊天记录' })).toBeVisible()
  const divider = page.getByRole('separator', { name: '调整聊天栏宽度' })
  const before = await divider.getAttribute('aria-valuenow')
  const width = (await page.locator('.chat').boundingBox())!.width
  await divider.press('ArrowLeft')
  await expect(divider).not.toHaveAttribute('aria-valuenow', before!)
  expect((await page.locator('.chat').boundingBox())!.width).toBeGreaterThan(width)
  await page.setViewportSize({ width: 390, height: 820 })
  await expect(divider).toHaveCount(0)
  await page.getByRole('button', { name: '展开聊天抽屉' }).click()
  await page.getByRole('button', { name: '字幕', exact: true }).click()
  await expect(transcript).toBeVisible()
  await page.goto('/settings/captions')
  await page.getByRole('button', { name: '清除字幕记录', exact: true }).click()
  await page.getByRole('button', { name: '确认清除字幕记录', exact: true }).click()
  await expect(page.getByText('本地字幕记录已清除。')).toBeVisible()
  await page.goBack()
  await page.getByRole('button', { name: '展开聊天抽屉' }).click()
  await page.getByRole('button', { name: '字幕', exact: true }).click()
  await expect(transcript.locator('.caption-line')).toHaveCount(0)
})

test('mobile room opens and collapses a shared chat and caption drawer by tap and vertical touch drag', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/tinyasr/**', route => route.abort())
  await page.goto('/')
  await page.getByRole('button', { name: '创建房间', exact: true }).click()
  await page.getByLabel('房间名称').fill('Mobile drawer')
  await page.getByLabel('房间内昵称').fill('Alice')
  await page.getByRole('dialog').getByRole('button', { name: '创建房间', exact: true }).click()
  const show = page.getByRole('button', { name: '展开聊天抽屉' })
  const hide = page.getByRole('button', { name: '收起聊天抽屉' })
  const composer = page.getByRole('textbox', { name: '聊天消息' })
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: '成员详情 Alice' })).toBeVisible()
  await expect(composer).toHaveCount(0)
  await show.click()
  await composer.fill('Draft stays here')
  await hide.click()
  await expect(composer).toHaveCount(0)
  await expect.poll(async () => (await show.boundingBox())?.y ?? 0).toBeGreaterThan(790)

  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  async function drag(handle: typeof show, distance: number) {
    const bounds = (await handle.boundingBox())!
    const x = Math.round(bounds.x + bounds.width / 2)
    const y = Math.round(bounds.y + bounds.height / 2)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + distance }] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await drag(show, -120)
  await expect(hide).toHaveAttribute('aria-expanded', 'true')
  await expect(composer).toHaveText('Draft stays here')
  await page.getByRole('button', { name: '字幕', exact: true }).click()
  const timeline = page.getByRole('log', { name: '字幕记录' })
  await expect(timeline).toBeVisible()
  await expect(page.getByRole('region', { name: '实时字幕' })).toHaveCount(0)
  await drag(hide, 120)
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await expect(timeline).toHaveCount(0)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await touch.detach()
  await show.click()
  await expect(timeline).toBeVisible()
})

for (const [lang, model, pattern] of [
  ['ja', 'ja', /[ぁ-ゖァ-ヺ一-龯]/],
  ['zh-Hans', 'zh', /[一-龯]/],
] as const) {
  test(`settings recognizes spoken ${lang} with its own model`, async ({ baseURL }) => {
    const sample = process.env[model === 'ja' ? 'PLAYWRIGHT_CAPTION_JA_WAV' : 'PLAYWRIGHT_CAPTION_ZH_WAV']
    test.skip(!sample || !existsSync(sample) || !existsSync(new URL(`../../public/tinyasr/${model}.tzf.gz`, import.meta.url)), 'Requires the local model and speech fixture')
    test.setTimeout(60000)
    const browser = await speechBrowser(sample)
    try {
      const page = await browser.newPage({ baseURL, locale: 'zh-CN', permissions: ['microphone'] })
      const requested: string[] = []
      page.on('request', request => { if (request.url().includes('.tzf.gz')) requested.push(request.url()) })
      await page.goto('/settings/captions')
      await page.getByLabel('识别语言').selectOption(lang)
      await page.getByRole('button', { name: '开始字幕测试' }).click()
      await expect(page.locator('[data-caption-transcript]')).toContainText(pattern, { timeout: 45000 })
      expect(requested).toEqual([new URL(`/tinyasr/${model}.tzf.gz.bin`, baseURL).href])
    } finally { await browser.close() }
  })
}
