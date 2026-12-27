import { type RefObject, useCallback, useRef } from "react"

import type { OpenFrame } from "./file-frame.tsx"
import { JUMP_WAIT_MS } from "./jumps.ts"

type Register = (tabId: string, frame: OpenFrame | undefined) => void

/**
 * Follows links to a sheet range: opens the spreadsheet and has its page show
 * the place, now or once it is there. `register` takes the pages as they come.
 */
export function useSheetPlaces(
  openFrames: RefObject<Map<string, OpenFrame>>,
  registerFrame: Register,
) {
  const pending = useRef<{ path: string; place: string }>(undefined)
  const register = useCallback<Register>(
    (tabId, frame) => {
      registerFrame(tabId, frame)
      const waiting = pending.current
      if (!frame || waiting?.path !== frame.path()) return
      pending.current = undefined
      frame.goTo(waiting.place)
    },
    [registerFrame],
  )
  /** `open` tells whether a tab shows the file at `path` now. */
  async function openAt(
    path: string,
    place: string,
    open: () => Promise<boolean>,
  ) {
    const jump = { path, place }
    pending.current = jump
    const drop = () => {
      if (pending.current === jump) pending.current = undefined
    }
    try {
      if (!(await open())) return drop()
    } catch (cause) {
      drop()
      throw cause
    }
    // A page that is there takes it now, one on its way as it registers.
    if (pending.current !== jump) return
    for (const frame of openFrames.current.values())
      if (frame.path() === path) {
        frame.goTo(place)
        drop()
      }
    setTimeout(drop, JUMP_WAIT_MS)
  }
  return { register, openAt }
}
