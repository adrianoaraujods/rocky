/** Seeds a fresh vault, then runs `rocky-server` on it (Playwright's webServer). */
import { spawn } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { seed, vault } from "./server.ts"

rmSync(vault, { recursive: true, force: true })
for (const [path, text] of Object.entries(seed)) {
  const file = join(vault, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

const binary = resolve(
  import.meta.dirname,
  "../../../target/debug/rocky-server",
)
const server = spawn(binary, [], { stdio: "inherit" })
server.on("exit", (code) => process.exit(code ?? 1))
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.kill(signal))
