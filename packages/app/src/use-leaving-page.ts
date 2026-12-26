import { type RefObject, useEffect, useRef } from "react"

import type { FrameSaves } from "./plugin-frame.tsx"
import type { OpenEditor } from "./use-autosave.ts"
import type { TabSaves } from "./use-tab-saves.ts"

/** Saves what the tabs hold as the page goes away, or may without a word. */
export function useLeavingPage(
  options: Pick<TabSaves, "anyUnsaved" | "enterFields"> & {
    flushLayout: () => Promise<void>
    /** The pages of plugins that can save, by tab id. */
    frameSaves: RefObject<Map<string, FrameSaves>>
    /** The editor each panel shows, by panel id. */
    saveSlots: Map<string, { current: OpenEditor | undefined }>
  },
) {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })
  useEffect(() => {
    const save = () => {
      const { enterFields, flushLayout, saveSlots } = latest.current
      enterFields()
      for (const { current } of saveSlots.values()) void current?.flush()
      void flushLayout()
    }
    // The browser asks the user, in words of its own.
    const ask = (event: BeforeUnloadEvent) => {
      latest.current.enterFields()
      if (!latest.current.anyUnsaved()) return
      event.preventDefault()
      save()
      for (const frame of latest.current.frameSaves.current.values())
        frame.flush().catch(() => {})
    }
    // A phone may end an app in the background without another word. The pages
    // in frames see to theirs.
    const hidden = () => {
      if (document.visibilityState === "hidden") save()
    }
    window.addEventListener("beforeunload", ask)
    window.addEventListener("pagehide", save)
    document.addEventListener("visibilitychange", hidden)
    return () => {
      window.removeEventListener("beforeunload", ask)
      window.removeEventListener("pagehide", save)
      document.removeEventListener("visibilitychange", hidden)
    }
  }, [])
}
