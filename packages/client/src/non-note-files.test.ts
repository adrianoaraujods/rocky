// Non-note files (issue #78): the desktop client opens them in their system
// app through the same public Client interface the shared tree uses.

import { expect, it } from "vitest"

import { createTauriClient, type Invoke } from "./tauri.ts"

it("opens a non-note file through the native command and named path argument", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    return undefined
  }) as Invoke
  const client = createTauriClient(invoke)

  await client.openFile?.("Assets/report.pdf")

  expect(calls).toEqual([
    {
      command: "open_file",
      args: { path: "Assets/report.pdf" },
    },
  ])
})

it("saves a non-note file's text through the native write_file command", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    return undefined
  }) as Invoke
  const client = createTauriClient(invoke)

  await client.writeFile("src/main.rs", "fn main() {}\n")

  expect(calls).toEqual([
    {
      command: "write_file",
      args: { path: "src/main.rs", text: "fn main() {}\n" },
    },
  ])
})
