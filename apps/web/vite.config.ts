import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

// `base: "./"` keeps every asset URL relative so Electron's `app://hayzen` protocol
// (and a plain file preview) resolve chunks without a dev server.
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      // `ipad.html` is the iPad companion, served by the desktop to paired tablets at `/ipad/`.
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        ipad: fileURLToPath(new URL("./ipad.html", import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\/]node_modules[\/](react|react-dom|scheduler)[\/]/.test(id)) return "react";
          if (id.includes("@tanstack")) return "router";
          if (id.includes("@base-ui") || id.includes("@floating-ui")) return "ui";
          if (id.includes("zod")) return "zod";
          return undefined;
        },
      },
    },
  },
});
