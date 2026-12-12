import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const liveBasemap = process.env.ROUTECAST_LIVE_BASEMAP === "1";
const preview = process.env.ROUTECAST_PREVIEW === "1";
const port = liveBasemap ? 5173 : 4173;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./browser",
  workers: 1,
  timeout: 30000,
  use: {
    baseURL,
    launchOptions: {
      executablePath:
        process.env.PLAYWRIGHT_CHROME ??
        (existsSync(chrome) ? chrome : undefined),
      args: [
        "--enable-webgl",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
      ],
    },
  },
  webServer: {
    command: preview
      ? `npm exec -- vite preview --host 127.0.0.1 --port ${port} --strictPort`
      : `npm run dev -- --port ${port} --bypass-lock`,
    url: baseURL,
    env: liveBasemap
      ? { ROUTECAST_BROWSER_TEST: "1" }
      : {
          ROUTECAST_BROWSER_TEST: "1",
          MAPTILER_API_KEY: "fixture-basemap-key",
        },
    reuseExistingServer: liveBasemap,
  },
});
