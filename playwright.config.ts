import { defineConfig } from "@playwright/test";

const port = 5173;
const baseURL = `http://127.0.0.1:${port}`;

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
    command: `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL + "/api/health",
    reuseExistingServer: !process.env.CI,
  },
});
