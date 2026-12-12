import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => {
  const repoDirectory = fileURLToPath(new URL("../", import.meta.url));
  const { MAPTILER_API_KEY = "" } = loadEnv(
    mode,
    repoDirectory,
    "MAPTILER_API_KEY",
  );

  return {
    cacheDir: process.env.ROUTECAST_BROWSER_TEST
      ? "node_modules/.vite-browser"
      : undefined,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "routecast-content-policy",
        apply: "build",
        transformIndexHtml: {
          order: "pre",
          handler: () => [
            {
              tag: "meta",
              attrs: {
                "http-equiv": "Content-Security-Policy",
                content:
                  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
                  "connect-src 'self' https://api.maptiler.com; img-src 'self' data: blob: https://api.maptiler.com; " +
                  "worker-src 'self' blob:; base-uri 'none'; object-src 'none'; form-action 'self'",
              },
              injectTo: "head-prepend",
            },
          ],
        },
      },
    ],
    envPrefix: [],
    define: {
      __MAPTILER_BROWSER_KEY__: JSON.stringify(MAPTILER_API_KEY),
    },
    server: {
      host: "127.0.0.1",
      strictPort: true,
      proxy: { "/api/": "http://127.0.0.1:8000" },
    },
    build: { sourcemap: false },
    test: {
      include: ["src/**/*.test.{ts,tsx}"],
      environment: "jsdom",
      coverage: {
        include: [
          "src/api.ts",
          "src/trip.ts",
          "src/mapData.ts",
          "src/App.tsx",
          "src/LocationField.tsx",
          "src/forecast.ts",
          "src/ForecastTimeline.tsx",
        ],
      },
    },
  };
});
