import { expect, test, type Page } from '@playwright/test'

async function mockCapture(page: Page) {
  await page.addInitScript(() => {
    const evidence = { peers: [] as RTCPeerConnection[], captures: [] as MediaStream[], audioRequested: false }
    Object.defineProperty(window, 'screenEvidence', { value: evidence })
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(options?: RTCConfiguration) { super(options); evidence.peers.push(this) }
    }
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async (options: DisplayMediaStreamOptions) => {
      const canvas = document.createElement('canvas')
      canvas.width = 1280
      canvas.height = 720
      const drawing = canvas.getContext('2d')!
      let phase = 0
      const stream = canvas.captureStream(15)
      const draw = () => {
        drawing.fillStyle = phase++ % 2 ? 'blue' : 'orange'
        drawing.fillRect(0, 0, canvas.width, canvas.height)
      }
      draw()
      const timer = window.setInterval(() => {
        if (stream.getVideoTracks()[0].readyState === 'ended') window.clearInterval(timer)
        else draw()
      }, 80)
      evidence.audioRequested = Boolean(options.audio)
      if (options.audio) {
        const audio = new AudioContext()
        const destination = audio.createMediaStreamDestination()
        const oscillator = audio.createOscillator()
        oscillator.connect(destination)
        oscillator.start()
        const audioTrack = destination.stream.getAudioTracks()[0]
        stream.addTrack(audioTrack)
        const release = window.setInterval(() => {
          if (audioTrack.readyState === 'ended') { window.clearInterval(release); void audio.close() }
        }, 80)
      }
      evidence.captures.push(stream)
      return stream
    } })
  })
}

async function join(page: Page, address: string, name: string) {
  await page.goto(address)
  await page.getByLabel('房间内昵称').fill(name)
  await page.getByRole('dialog').getByRole('button', { name: '加入房间', exact: true }).click()
}

function inspectUpload(page: Page) {
  return page.evaluate(() => {
    const entry = (window as unknown as { screenEvidence: { peers: RTCPeerConnection[]; audioRequested: boolean } }).screenEvidence
    const peers = entry.peers.filter(peer => peer.signalingState !== 'closed')
    const video = peers.flatMap(peer => peer.getSenders().filter(sender => sender.track?.kind === 'video'))
    return {
      video: video.length,
      audio: peers.filter(peer => peer.getTransceivers().filter(slot => slot.receiver.track.kind === 'audio')[1]?.sender.track).length,
      audioRequested: entry.audioRequested,
      encoding: video[0]?.getParameters().encodings[0],
    }
  })
}

async function start(page: Page) {
  await page.getByRole('button', { name: '共享屏幕', exact: true }).click()
  const warning = page.getByRole('dialog', { name: '共享屏幕' })
  await expect(warning).toContainText('建议房间人数控制在 5 人以内')
  await warning.getByRole('button', { name: '选择共享来源' }).click()
}

test('screen sharing follows viewer subscriptions on desktop and mobile, and supports concurrent sharers', async ({ page: alice, browser }) => {
  await mockCapture(alice)
  await alice.goto('/settings/screen')
  await alice.getByLabel('共享上传模式').selectOption('manual')
  await alice.getByLabel('共享最高分辨率').selectOption('480')
  await alice.getByLabel('共享最高帧率').selectOption('10')
  await alice.getByRole('switch', { name: '共享桌面音频' }).check()
  await alice.getByRole('button', { name: '保存设置' }).click()
  await expect(alice.getByText('设置已保存。', { exact: true })).toBeVisible()
  await alice.goto('/')
  await alice.getByRole('button', { name: '创建房间', exact: true }).click()
  await alice.getByLabel('房间名称').fill('Desktop share')
  await alice.getByLabel('房间内昵称').fill('Alice')
  await alice.getByRole('dialog').getByRole('button', { name: '创建房间', exact: true }).click()
  await expect(alice).toHaveURL(/\/room\//)
  const address = alice.url()

  const desktop = await browser.newContext({ locale: 'zh-CN', permissions: ['microphone'] })
  const mobile = await browser.newContext({ locale: 'zh-CN', permissions: ['microphone'], viewport: { width: 390, height: 844 }, hasTouch: true })
  try {
    const bob = await desktop.newPage()
    const carol = await mobile.newPage()
    await mockCapture(carol)
    await join(bob, address, 'Bob')
    await join(carol, address, 'Carol')
    await start(alice)
    await expect(bob.getByRole('button', { name: 'Alice 正在共享画面' })).toBeVisible()
    await expect(carol.getByRole('button', { name: '展开屏幕共享抽屉' })).toHaveAttribute('aria-expanded', 'false')
    expect(await inspectUpload(alice)).toMatchObject({ video: 0, audio: 0, audioRequested: true })

    await bob.getByRole('button', { name: '展开屏幕共享抽屉' }).click()
    const aliceTile = bob.getByRole('region', { name: 'Alice 的共享画面' })
    await expect.poll(() => aliceTile.locator('video').evaluate((element: HTMLVideoElement) => element.videoWidth)).toBeGreaterThan(0)
    await expect.poll(() => inspectUpload(alice)).toMatchObject({
      video: 1, audio: 1, encoding: { maxBitrate: 2400000, maxFramerate: 10, scaleResolutionDownBy: 1.5 },
    })

    const touch = await carol.context().newCDPSession(carol)
    async function drag(label: string, dy: number) {
      const { x, y, width, height } = (await carol.getByRole('button', { name: label }).boundingBox())!
      const start = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...start, y: start.y + dy }] })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await drag('展开屏幕共享抽屉', 140)
    await expect(carol.getByRole('button', { name: '收起屏幕共享抽屉' })).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(() => inspectUpload(alice)).toMatchObject({ video: 2, audio: 2 })
    await aliceTile.getByRole('button', { name: '暂停接收画面' }).click()
    await expect.poll(() => inspectUpload(alice)).toMatchObject({ video: 1, audio: 1 })
    await expect.poll(async () => (await carol.getByRole('button', { name: '收起屏幕共享抽屉' }).boundingBox())?.y ?? 0).toBeGreaterThan(500)
    await drag('收起屏幕共享抽屉', -140)
    await expect.poll(() => inspectUpload(alice)).toMatchObject({ video: 0, audio: 0 })
    await touch.detach()

    const picker = bob.getByLabel('观看画面')
    await picker.selectOption({ label: 'Alice' })
    await aliceTile.getByRole('button', { name: '继续接收画面' }).click()
    const fullscreen = aliceTile.getByRole('button', { name: '全屏播放共享画面' })
    await expect(fullscreen).toBeVisible()
    await expect.poll(() => inspectUpload(alice)).toMatchObject({ video: 1, audio: 1 })
    await fullscreen.click()
    await expect.poll(() => bob.evaluate(() => document.fullscreenElement?.className)).toBe('shared-screen-tile')
    await fullscreen.click()
    await expect.poll(() => bob.evaluate(() => Boolean(document.fullscreenElement))).toBe(false)
    await aliceTile.getByRole('slider', { name: '共享播放音量' }).press('Home')
    await expect(aliceTile.locator('video')).toHaveJSProperty('volume', 0)

    await start(carol)
    await expect(picker.getByRole('option', { name: 'Carol' })).toHaveCount(1)
    expect(await inspectUpload(carol)).toMatchObject({ video: 0, audio: 0, audioRequested: false })
    await picker.selectOption('')
    const carolTile = bob.getByRole('region', { name: 'Carol 的共享画面' })
    await expect.poll(() => carolTile.locator('video').evaluate((element: HTMLVideoElement) => element.videoWidth)).toBeGreaterThan(0)
    await expect(fullscreen).toHaveCount(0)
    await expect.poll(() => inspectUpload(carol)).toMatchObject({ video: 1, audio: 0 })
    await bob.getByRole('button', { name: '收起屏幕共享抽屉' }).click()
    await expect.poll(() => inspectUpload(carol)).toMatchObject({ video: 0, audio: 0 })
    await expect.poll(() => inspectUpload(alice)).toMatchObject({ video: 0, audio: 0 })
    await alice.evaluate(() => {
      const evidence = (window as unknown as { screenEvidence: { captures: MediaStream[] } }).screenEvidence
      evidence.captures[0].getVideoTracks()[0].dispatchEvent(new Event('ended'))
    })
    await expect(bob.getByRole('button', { name: 'Carol 正在共享画面' })).toBeVisible()
    await expect(alice.getByRole('button', { name: '共享屏幕', exact: true })).toBeEnabled()
    expect(await alice.evaluate(() => (window as unknown as {
      screenEvidence: { captures: MediaStream[] }
    }).screenEvidence.captures[0].getTracks().every(track => track.readyState === 'ended'))).toBe(true)
    await carol.getByRole('button', { name: '停止共享', exact: true }).click()
    await expect(bob.getByRole('button', { name: '展开屏幕共享抽屉' })).toHaveCount(0)
  } finally {
    await Promise.all([desktop.close(), mobile.close()])
  }
})
