import type { Client, DrawingConversion } from "@rocky/client"
import { type RefObject, useRef, useState } from "react"

import {
  type ConvertedDrawing,
  convertedDrawing,
} from "./drawing-conversion.ts"
import { editorProblem } from "./tab-problems.ts"
import { messageOf } from "./tab-state.tsx"
import type { TabSaves } from "./use-tab-saves.ts"
import type { VaultMove } from "./vault-moves.ts"
import { readVaultText } from "./vault-text.ts"

/** An Obsidian drawing that the user wants converted, and what is known of it. */
export type DrawingToConvert = {
  path: string
  /** Of the note as `converted` was made of it. */
  hash?: string
  converted?: ConvertedDrawing
  plan?: DrawingConversion
  /** Why it could not be done, or not yet. */
  problem?: string
  running?: boolean
}

/**
 * Converts Obsidian drawings to `.excalidraw` files (ADR-0038): first tells what
 * that does, and does it once the user agrees.
 */
export function useDrawingConversion({
  client,
  moving,
  saves: { affectedBy, flushFor, flushPages },
  whileMoving,
  onConverted,
}: {
  client: Client | undefined
  moving: RefObject<VaultMove | undefined>
  saves: TabSaves
  whileMoving: <T>(path: string, run: () => Promise<T>) => Promise<T>
  /** The drawing at `from` is now the one at `to`. */
  onConverted: (from: string, to: string) => Promise<void>
}) {
  const [asked, setAsked] = useState<DrawingToConvert>()
  // What was asked for last: an earlier one may still be read.
  const latest = useRef<object>(undefined)

  /**
   * Has the drawing and all that may link to it saved. An edit left out would
   * go to the trash with the drawing, or be a link that is not updated.
   */
  async function saveFor(path: string) {
    await flushFor(path)
    await flushPages()
    for (const editor of affectedBy(path).editors) {
      const problem = editorProblem(editor)
      if (problem) throw new Error(problem.reason)
    }
  }

  async function read(path: string): Promise<DrawingToConvert> {
    if (!client) throw new Error("No vault is open.")
    await saveFor(path)
    // First: a change after this is found as the drawing is converted.
    const hash = await client.contentHash(path)
    if (hash === null) throw new Error(`${path} is no longer in the vault.`)
    const text = await readVaultText(client, path)
    const converted = await convertedDrawing(text, path, client, document)
    const plan = await client.drawingConversion(path, converted.drawing)
    return { path, hash, converted, plan }
  }

  /** Reads the drawing at `path` and shows what converting it does. */
  async function ask(path: string, note?: string) {
    const own = {}
    latest.current = own
    setAsked({ path })
    let found: DrawingToConvert
    try {
      found = { ...(await read(path)), problem: note }
    } catch (cause) {
      found = { path, problem: `It can't be converted: ${messageOf(cause)}` }
    }
    if (latest.current === own) setAsked(found)
  }

  function cancel() {
    latest.current = undefined
    setAsked(undefined)
  }

  async function convert() {
    const { path, hash, converted, plan, running } = asked ?? {}
    if (!client || !path || !hash || !converted || !plan || running) return
    setAsked({ ...asked, path, problem: undefined, running: true })
    let made: string | undefined
    try {
      await saveFor(path)
      made = await whileMoving(path, async () => {
        // Only what the user was told of is done.
        const now = await client.drawingConversion(path, converted.drawing)
        const same = JSON.stringify(now) === JSON.stringify(plan)
        if (!same || (await client.contentHash(path)) !== hash) return undefined
        for (const { note } of now.rewrites)
          moving.current?.rewritten.set(note, "links")
        return client.convertDrawing(path, hash, converted.drawing)
      })
    } catch (cause) {
      setAsked({
        path,
        hash,
        converted,
        plan,
        problem: `It was not converted: ${messageOf(cause)}`,
      })
      return
    }
    if (made === undefined) {
      await ask(path, "The files changed meanwhile. This is what it does now.")
      return
    }
    // The dialog stays until the original's tab is gone: nothing can be typed
    // there, which would have no file to be saved in.
    try {
      await onConverted(path, made)
    } finally {
      cancel()
    }
  }

  return { asked, ask, cancel, convert }
}
