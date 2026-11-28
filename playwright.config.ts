import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:5173";

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL,
    locale: "zh-CN",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    permissions: ["microphone", "clipboard-read", "clipboard-write"],
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm run dev --host 127.0.0.1",
    url: baseURL + "/api/health",
    reuseExistingServer: false,
  },
});
