import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";

/**
 * Electron Chromium and modern Safari all support WOFF2, and Hayzen ships in Latin scripts
 * (English + accented European names). Stripping legacy .woff/.ttf fallbacks (KaTeX + Zilla Slab)
 * and non-Latin @fontsource-variable subsets cuts ~1.1 MB from web-dist with zero visual loss.
 */
function woff2LatinFontsOnly(): Plugin {
  return {
    name: "hayzen-woff2-latin-fonts",
    enforce: "pre",
    transform(code, id) {
      const cleanId = id.split("?")[0] ?? id;
      if (cleanId.endsWith("katex.min.css") || cleanId.includes("@fontsource/zilla-slab")) {
        const stripped = code.replace(
          /,\s*url\([^)]+\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/gi,
          "",
        );
        return stripped === code ? null : { code: stripped, map: null };
      }
      if (cleanId.includes("@fontsource-variable") && cleanId.endsWith(".css")) {
        const stripped = code.replace(/@font-face\s*\{[^}]*\}/g, (block) =>
          /-latin(?:-ext)?-/.test(block) ? block : "",
        );
        return stripped === code ? null : { code: stripped, map: null };
      }
      return null;
    },
  };
}

// `base: "./"` keeps every asset URL relative so Electron's `app://hayzen` protocol
// (and a plain file preview) resolve chunks without a dev server.
export default defineConfig({
  base: "./",
  plugins: [woff2LatinFontsOnly(), react(), tailwindcss()],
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
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react";
          if (id.includes("@tanstack")) return "router";
          if (id.includes("lucide-react")) return "icons";
          if (id.includes("@base-ui")) return "ui-primitives";
          return undefined;
        },
      },
    },
  },
});
