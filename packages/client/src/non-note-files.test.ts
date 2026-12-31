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

it("shows a file or folder through the native show_in_explorer command", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    return undefined
  }) as Invoke

  await createTauriClient(invoke).showInExplorer?.("Assets")

  expect(calls).toEqual([
    { command: "show_in_explorer", args: { path: "Assets" } },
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

it("makes a plugin's file through the native create_file command", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    return "Sketches/Plan.excalidraw"
  }) as Invoke
  const client = createTauriClient(invoke)

  const path = await client.createFile("Sketches", "Plan.excalidraw", "{}")

  expect(path).toBe("Sketches/Plan.excalidraw")
  expect(calls).toEqual([
    {
      command: "create_file",
      args: { folder: "Sketches", name: "Plan.excalidraw", text: "{}" },
    },
  ])
})

it("copies a file through the native copy_file command", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    return "Assets/report 1.pdf"
  }) as Invoke
  const client = createTauriClient(invoke)

  expect(await client.copyFile("Assets/report.pdf")).toBe("Assets/report 1.pdf")
  expect(calls).toEqual([
    { command: "copy_file", args: { path: "Assets/report.pdf" } },
  ])
})

it("makes a file from a template through the native command", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    return { path: "Work/Monday.typ" }
  }) as Invoke
  const client = createTauriClient(invoke)
  const now = "2026-03-07T14:05:09"

  const made = await client.createFromTemplate(
    "Templates/Day.typ",
    "Work",
    "Monday",
    now,
  )

  expect(made).toEqual({ path: "Work/Monday.typ" })
  expect(calls).toEqual([
    {
      command: "create_from_template",
      args: {
        template: "Templates/Day.typ",
        folder: "Work",
        name: "Monday",
        now,
      },
    },
  ])
})

it("saves a file's bytes through the native write_file_bytes command, as base64", async () => {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    return undefined
  }) as Invoke
  const client = createTauriClient(invoke)

  // "PK" then bytes that are not UTF-8 text.
  await client.writeFileBytes(
    "Budget.xlsx",
    new Uint8Array([0x50, 0x4b, 0xff, 0x00]),
  )

  expect(calls).toEqual([
    {
      command: "write_file_bytes",
      args: { path: "Budget.xlsx", bytes: "UEv/AA==" },
    },
  ])

  await client.writeFileBytes(
    "Budget.xlsx",
    new Uint8Array([0x50]),
    new Uint8Array([0x50, 0x4b]),
  )
  expect(calls[1].args).toEqual({
    path: "Budget.xlsx",
    bytes: "UA==",
    base: "UEs=",
  })
})
