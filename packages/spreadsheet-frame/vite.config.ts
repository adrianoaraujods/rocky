import { defineConfig, type Plugin } from "vitest/config"

/**
 * Leaves out Univer's tables of where words break in 70 languages: more than a
 * third of the script, which the browser reads at every start since it is one
 * file. A word of those languages that is too long for its line then breaks as
 * in other spreadsheets, without a hyphen. English is not in a table of its own.
 */
function withoutHyphenation(): Plugin {
  let found = false
  return {
    name: "without-hyphenation",
    apply: "build",
    transform(code, id) {
      if (!id.includes("/@univerjs/engine-render/")) return
      const without = code.replace(
        /const PATTERN_LOADERS = \{[^}]*\};/,
        (loaders) =>
          // A table that breaks no word: a missing one is asked for again.
          loaders.replace(
            /import\("[^"]*"\)/g,
            () => `Promise.resolve(${JSON.stringify(["0", "{}"])})`,
          ),
      )
      if (without === code) return
      found = true
      return { code: without, map: null }
    },
    buildEnd(error) {
      if (!error && !found)
        this.error("Univer's hyphenation tables are not where they were")
    },
  }
}

// The spreadsheet page of the spreadsheet plugin (ADR-0029): one script and
// one stylesheet, both self-contained. The page runs in a frame whose CSP
// allows no other file to load, so every font and image is inlined and the
// dynamic imports of the libraries are folded into the script.
export default defineConfig(({ command }) => ({
  plugins: [withoutHyphenation()],
  // Only the build bundles Univer; the tests run the plain modules.
  define:
    command === "build"
      ? {
          "process.env.NODE_ENV": JSON.stringify("production"),
          // A bundled script has no URL of its own.
          "import.meta.url": "undefined",
        }
      : {},
  build: {
    target: "es2022",
    lib: {
      entry: "src/main.ts",
      formats: ["iife"],
      name: "RockySpreadsheet",
      fileName: () => "frame.js",
      cssFileName: "frame",
    },
    cssCodeSplit: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  test: { environment: "node" },
}))
