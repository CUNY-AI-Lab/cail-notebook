import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const pdfjsRoot = path.resolve(here, "../node_modules/pdfjs-dist");

/**
 * pdf.js loads a few files at run time: WebAssembly decoders for JBIG2/JPEG 2000 scans and colour
 * profiles, the standard fonts, and the character maps CJK PDFs need. The CSP allows only this
 * origin, so they are copied into the build under /notebook/pdfjs/ (never fetched from a CDN).
 */
function pdfjsAssets(): Plugin {
  const folders: Array<[string, (name: string) => boolean]> = [
    // quickjs (JavaScript inside PDFs) is left out: the notebook never runs PDF scripts.
    ["wasm", (name) => (name.endsWith(".wasm") || name.startsWith("LICENSE")) && !name.includes("quickjs") && !name.includes("QUICKJS")],
    ["standard_fonts", () => true],
    ["cmaps", () => true],
  ];
  return {
    name: "cail-notebook-pdfjs-assets",
    apply: "build",
    generateBundle() {
      for (const [folder, keep] of folders) {
        const dir = path.join(pdfjsRoot, folder);
        for (const name of readdirSync(dir)) {
          if (!keep(name)) continue;
          this.emitFile({ type: "asset", fileName: `pdfjs/${folder}/${name}`, source: readFileSync(path.join(dir, name)) });
        }
      }
    },
  };
}

export default defineConfig({
  root: here,
  base: "/notebook/",
  plugins: [react(), pdfjsAssets()],
  build: {
    outDir: path.resolve(here, "dist"),
    emptyOutDir: true,
    target: "es2022",
    // Keep every asset a file: the CSP forbids data: scripts and inline styles.
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1600,
  },
  worker: { format: "es" },
});
