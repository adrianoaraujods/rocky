import { defineConfig, type Plugin } from "vitest/config"

/**
 * Changes a piece of Univer's code in the build. Fails when it is not there, as
 * after an upgrade: look then whether the change is still needed.
 */
function patchUniver(
  what: string,
  name: string,
  piece: RegExp,
  change: (piece: string) => string,
): Plugin {
  let found = false
  return {
    name: `patch-univer-${name}`,
    apply: "build",
    transform(code, id) {
      if (!id.includes(`/@univerjs/${name}/`) || !piece.test(code)) return
      found = true
      return { code: code.replace(piece, change), map: null }
    },
    buildEnd(error) {
      if (!error && !found) this.error(`Univer's ${what} is not where it was`)
    },
  }
}

/**
 * Leaves out the tables of where words break in 70 languages: more than a third
 * of the script, which the browser reads at every start since it is one file.
 * A word of those languages that is too long for its line then breaks without a
 * hyphen, as in other spreadsheets. English is not among them.
 */
const withoutHyphenation = patchUniver(
  "list of hyphenation tables",
  "engine-render",
  /const PATTERN_LOADERS = \{[^}]*\};/,
  (loaders) =>
    // A table that breaks no word: one that is missing is asked for again.
    loaders.replace(
      /import\("[^"]*"\)/g,
      () => `Promise.resolve(${JSON.stringify(["0", "{}"])})`,
    ),
)

/** Shows the sheet as soon as it can be, rather than 300 ms later. */
const withoutDelay = patchUniver(
  "delay before the first sheet",
  "ui",
  /(?<=\}, STEADY_TIMEOUT\);\s*\}, )300(?=\);)/,
  () => "0",
)

// The spreadsheet page of the spreadsheet plugin (ADR-0029): one script and
// one stylesheet, both self-contained. The page runs in a frame whose CSP
// allows no other file to load, so every font and image is inlined and the
// dynamic imports of the libraries are folded into the script.
export default defineConfig(({ command }) => ({
  plugins: [withoutHyphenation, withoutDelay],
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
