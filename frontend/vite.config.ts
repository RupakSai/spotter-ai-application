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
    plugins: [react(), tailwindcss()],
    envPrefix: [],
    define: {
      __MAPTILER_BROWSER_KEY__: JSON.stringify(MAPTILER_API_KEY),
    },
    server: {
      host: "127.0.0.1",
      strictPort: true,
      proxy: { "/api/": "http://127.0.0.1:8000" },
    },
    test: { environment: "jsdom" },
  };
});
