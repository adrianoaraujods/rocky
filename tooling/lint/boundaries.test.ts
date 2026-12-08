/**
 * The `app` and `ui` packages must run unchanged in the browser, in Tauri and
 * against the server (ADR-0016, ADR-0018), so they never import Tauri APIs or
 * touch browser storage. This checks the repo's real Oxlint config enforces
 * that, by linting probe files written into each package.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterAll, describe, expect, it } from "vitest"

const root = resolve(import.meta.dirname, "../..")
// Probe directories are skipped by `pnpm lint` (see its --ignore-pattern).
const probeDir = (pkg: string) => join(root, pkg, ".lint-probe")
const probePackages = ["packages/app", "packages/ui", "apps/web"]

afterAll(() => {
  for (const pkg of probePackages)
    rmSync(probeDir(pkg), { recursive: true, force: true })
})

type Diagnostic = { code: string; filename: string }

let probeCount = 0
function lint(pkg: string, source: string): string[] {
  const dir = probeDir(pkg)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `probe-${probeCount++}.ts`)
  writeFileSync(file, source)
  let stdout: string
  try {
    stdout = execFileSync("pnpm", ["exec", "oxlint", "-f", "json", file], {
      cwd: root,
      encoding: "utf8",
    })
  } catch (error) {
    stdout = (error as { stdout: string }).stdout
  }
  const { diagnostics } = JSON.parse(stdout) as { diagnostics: Diagnostic[] }
  return diagnostics.map((d) => d.code)
}

const violations = {
  "a Tauri API import": `import { invoke } from "@tauri-apps/api/core"\nexport const x = invoke\n`,
  "a Tauri plugin import": `import { open } from "@tauri-apps/plugin-dialog"\nexport const x = open\n`,
  localStorage: `export const x = localStorage.getItem("k")\n`,
  sessionStorage: `export const x = sessionStorage.length\n`,
  indexedDB: `export const x = indexedDB.open("db")\n`,
  "window.localStorage": `export const x = window.localStorage\n`,
  "globalThis.indexedDB": `export const x = globalThis.indexedDB\n`,
  "navigator.storage (OPFS)": `export const x = navigator.storage.getDirectory()\n`,
  "an IndexedDB wrapper library": `import { get } from "idb-keyval"\nexport const x = get\n`,
}

const boundaryRules = [
  "eslint(no-restricted-imports)",
  "eslint(no-restricted-globals)",
  "eslint(no-restricted-properties)",
]

describe.each(["packages/app", "packages/ui"])("%s", (pkg) => {
  it.each(Object.entries(violations))("rejects %s", (_name, source) => {
    const codes = lint(pkg, source)
    expect(codes.some((code) => boundaryRules.includes(code))).toBe(true)
  })

  it("accepts code that stays inside the boundary", () => {
    expect(lint(pkg, `export const x = document.title\n`)).toEqual([])
  })
})

describe("apps/web", () => {
  it("is an entry point, outside the boundary, so it may use browser storage", () => {
    expect(lint("apps/web", violations.localStorage)).toEqual([])
  })
})
