/// <reference lib="webworker" />
/**
 * The Web Worker that hosts `rocky-engine` (ADR-0015). Loads the WASM module
 * and the bundled fonts on the first call, then answers `createEngine`.
 */
import codeBold from "../fonts/code/IosevkaConcreteCode-Bold.ttf?url"
import codeBoldItalic from "../fonts/code/IosevkaConcreteCode-BoldItalic.ttf?url"
import codeItalic from "../fonts/code/IosevkaConcreteCode-Italic.ttf?url"
import codeRegular from "../fonts/code/IosevkaConcreteCode-Regular.ttf?url"
import mathBold from "../fonts/math/ConcreteMath-Bold.otf?url"
import mathRegular from "../fonts/math/ConcreteMath-Regular.otf?url"
import textBold from "../fonts/text/IosevkaConcreteText-Bold.ttf?url"
import textBoldItalic from "../fonts/text/IosevkaConcreteText-BoldItalic.ttf?url"
import textItalic from "../fonts/text/IosevkaConcreteText-Italic.ttf?url"
import textRegular from "../fonts/text/IosevkaConcreteText-Regular.ttf?url"
import init, * as wasm from "../wasm/rocky_engine.js"
import wasmUrl from "../wasm/rocky_engine_bg.wasm?url"
import { serveEngine } from "./serve.ts"

const fontUrls = [
  textRegular,
  textItalic,
  textBold,
  textBoldItalic,
  codeRegular,
  codeItalic,
  codeBold,
  codeBoldItalic,
  mathRegular,
  mathBold,
]

// Read by the first PDF only.
const typstFontUrls = Object.values(
  import.meta.glob<string>("../wasm/fonts/*.{ttf,otf}", {
    query: "?url",
    import: "default",
    eager: true,
  }),
)

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not load ${url}: ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

serveEngine(self, async () => {
  const [, ...fonts] = await Promise.all([
    init({ module_or_path: wasmUrl }),
    ...fontUrls.map(fetchBytes),
  ])
  return {
    module: wasm,
    fonts,
    typstFonts: () => Promise.all(typstFontUrls.map(fetchBytes)),
  }
})
