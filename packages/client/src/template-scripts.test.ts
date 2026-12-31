// Added by Rocky (not from Typbase).
//
// The scripts of templates (ADR-0042) through the Tauri transport: a fake
// `invoke` and a fake channel stand in for the shell.

import { expect, it, vi } from "vitest"

import { createTauriTemplateScripts, type ScriptEventChannel } from "./tauri.ts"
import type { ScriptQuestion } from "./types.ts"

const INPUT = {
  title: "Plan",
  folder: "",
  path: "Plan.md",
  type: "markdown",
  today: "2026-03-07",
  now: "2026-03-07T14:05:09",
}

it("hands over what a script asks, and the answers of that run", async () => {
  const channel: ScriptEventChannel = { onmessage: () => {} }
  const calls: [string, Record<string, unknown> | undefined][] = []
  const invoke = async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args])
  }
  const host = createTauriTemplateScripts(invoke as never, () => channel)
  const asked: {
    question: ScriptQuestion
    answer: (text: string) => Promise<void>
    signal: AbortSignal
  }[] = []
  const run = host.run("T/A.js", INPUT, (question, answer, signal) =>
    asked.push({ question, answer, signal }),
  )
  await run.outcome
  const id = calls[0]?.[1]?.run
  expect(calls[0]).toEqual([
    "run_template_script",
    { run: id, script: "T/A.js", input: INPUT, events: channel },
  ])

  const question = { question: "Who?", options: ["Ana"], default: "Ana" }
  channel.onmessage({ event: "asked", id: 1, ...question })
  expect(asked[0]?.question).toEqual(question)
  await asked[0]?.answer("Ana")
  const args = { run: id, question: 1, answer: "Ana" }
  expect(calls.at(-1)).toEqual(["answer_template_script", args])

  channel.onmessage({ event: "asked", id: 2, question: "Where?" })
  channel.onmessage({ event: "withdrawn", id: 1 })
  expect(asked[1]?.signal.aborted).toBe(false)
  const gone = vi.fn<() => void>()
  asked[1]?.signal.addEventListener("abort", gone)
  channel.onmessage({ event: "withdrawn", id: 2 })
  expect(gone).toHaveBeenCalledOnce()
})
