import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import deployment from "./vercel.json" with { type: "json" };

const securityHeaders = Object.fromEntries(
  deployment.headers.flatMap((entry) =>
    entry.headers.map(({ key, value }) => [key, value]),
  ),
);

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
    plugins: [react(), tailwindcss()],
    envPrefix: [],
    define: {
      __MAPTILER_BROWSER_KEY__: JSON.stringify(MAPTILER_API_KEY),
    },
    server: {
      host: "127.0.0.1",
      strictPort: true,
      // Keep the browser's Host, as the Vercel rewrite does, so Django's
      // CSRF origin check compares the real page origin.
      proxy: {
        "/api/": { target: "http://127.0.0.1:8000", changeOrigin: false },
      },
    },
    preview: { headers: securityHeaders },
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
          "src/routeSummary.ts",
          "src/TripPlanner.tsx",
          "src/TripResults.tsx",
          "src/CheckpointCard.tsx",
          "src/RiskBadge.tsx",
          "src/Sheet.tsx",
        ],
      },
    },
  };
});
