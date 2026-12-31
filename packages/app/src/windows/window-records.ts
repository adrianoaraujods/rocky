import type { WindowPlace } from "@rocky/client"
import { useMemo, useRef, useState } from "react"

import { type SavedWindow, windowOf } from "../layout-persist.ts"

/** A name that the shell takes for one of the app's windows. */
const newWindowName = () => `window-${Math.random().toString(36).slice(2)}`

/** A window beside the main one, as the vault's layout keeps it. */
export type WindowRecord = {
  name: string
  window: SavedWindow
  /** Restored with the vault, and yet to be opened. */
  waiting?: boolean
}

/**
 * The windows that the open vault has beside the main one, which writes them in
 * the layout. Where there can be none they are kept as they were read, for the
 * devices that can.
 */
export type WindowRecords = {
  /** As rendered. */
  saved: readonly SavedWindow[]
  /** As they are by now. */
  now: () => readonly WindowRecord[]
  /** The vault opened with `windows`; without any, it closed. */
  restored: (windows: readonly SavedWindow[]) => void
  add: (window: SavedWindow) => WindowRecord
  opened: (name: string) => void
  /** The window `name` tells what its layout is. */
  update: (name: string, text: string, place: WindowPlace | undefined) => void
  remove: (name: string) => void
}

export function useWindowRecords(): WindowRecords {
  const [records, setRecords] = useState<readonly WindowRecord[]>([])
  const now = useRef(records)
  const saved = useMemo(() => records.map(({ window }) => window), [records])
  const actions = useMemo(() => {
    const change = (next: readonly WindowRecord[]) => {
      now.current = next
      setRecords(next)
    }
    const edit = (
      name: string,
      to: (record: WindowRecord) => WindowRecord | undefined,
    ) =>
      change(
        now.current.flatMap((record) =>
          record.name === name ? (to(record) ?? []) : record,
        ),
      )
    return {
      now: () => now.current,
      restored: (windows: readonly SavedWindow[]) =>
        change(
          windows.map((window) => ({
            name: newWindowName(),
            window,
            waiting: true,
          })),
        ),
      add(window: SavedWindow) {
        const record = { name: newWindowName(), window }
        change([...now.current, record])
        return record
      },
      opened: (name: string) => edit(name, ({ window }) => ({ name, window })),
      update: (name: string, text: string, place: WindowPlace | undefined) =>
        edit(name, (record) => ({
          ...record,
          window: windowOf(text, place) ?? record.window,
        })),
      remove: (name: string) => edit(name, () => undefined),
    }
  }, [])
  return useMemo(() => ({ saved, ...actions }), [saved, actions])
}
