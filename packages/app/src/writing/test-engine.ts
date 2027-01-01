import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { createEngine } from "@rocky/engine"
import * as wasm from "../../../engine/wasm/rocky_engine.js"
import { serveEngine } from "../../../engine/src/serve.ts"
import type { Reading } from "./marks.ts"
import { readTypst } from "./typst.ts"

/** The real Typst engine, to read notes and to say whether they compile. */
export function typstNotes() {
  const pkg = resolve(import.meta.dirname, "../../../engine")
  wasm.initSync({
    module: readFileSync(join(pkg, "wasm/rocky_engine_bg.wasm")),
  })
  const fonts = ["text", "code", "math"].flatMap((dir) =>
    readdirSync(join(pkg, "fonts", dir))
      .filter((file) => /\.(ttf|otf)$/.test(file))
      .map((file) => readFileSync(join(pkg, "fonts", dir, file))),
  )
  const { port1, port2 } = new MessageChannel()
  serveEngine(port2, async () => ({ module: wasm, fonts }))
  const engine = createEngine(() => port1)
  const path = "Note.typ"
  return {
    async read(text: string): Promise<Reading> {
      // The engine knows a note's syntax once it has compiled it.
      await engine.compile({ path, text, width: 600 })
      return readTypst(text, await engine.highlight({ path, text }))
    },
    /** What keeps `text` from compiling. */
    async errors(text: string): Promise<string[]> {
      const { diagnostics } = await engine.compile({ path, text, width: 600 })
      return diagnostics
        .filter(({ severity }) => severity === "error")
        .map(({ message }) => message)
    },
    dispose: () => engine.dispose(),
  }
}
