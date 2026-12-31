import type { WindowPlace } from "@rocky/client"
import { useMemo, useRef, useState } from "react"

import { movedWindow, type SavedWindow, windowOf } from "../layout-persist.ts"
import type { TabElsewhere } from "./messages.ts"

/** A name that the shell takes for one of the app's windows. */
const newWindowName = () => `window-${Math.random().toString(36).slice(2)}`

/** A window beside the main one, as the vault's layout keeps it. */
export type WindowRecord = {
  name: string
  window: SavedWindow
  /** Restored with the vault, and yet to be opened. */
  waiting?: boolean
  /** It tells its layout itself by now, with the files where they are. */
  told?: boolean
  /** The tab it was opened for. */
  takes?: TabElsewhere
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
  add: (window: SavedWindow, takes?: TabElsewhere) => WindowRecord
  opened: (name: string) => void
  /** The window `name` tells what its layout is. */
  update: (name: string, text: string, place: WindowPlace | undefined) => void
  /** Files were renamed or moved: those yet to show theirs find them there. */
  renamed: (renames: readonly { from: string; to: string }[]) => void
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
      add(window: SavedWindow, takes?: TabElsewhere) {
        const record = { name: newWindowName(), window, takes }
        change([...now.current, record])
        return record
      },
      opened: (name: string) =>
        edit(name, (record) => ({ ...record, waiting: undefined })),
      update: (name: string, text: string, place: WindowPlace | undefined) =>
        edit(name, (record) => ({
          ...record,
          told: true,
          window: windowOf(text, place) ?? record.window,
        })),
      renamed(renames: readonly { from: string; to: string }[]) {
        if (renames.length === 0 || now.current.every(({ told }) => told))
          return
        change(
          now.current.map((record) =>
            record.told
              ? record
              : { ...record, window: movedWindow(record.window, renames) },
          ),
        )
      },
      remove: (name: string) => edit(name, () => undefined),
    }
  }, [])
  return useMemo(() => ({ saved, ...actions }), [saved, actions])
}
