import type { ComponentProps, ReactNode } from "react"

import { NoteHistoryContext } from "./tab-toolbar.tsx"
import { FrameShortcuts } from "./use-shortcuts.ts"

/** What parts far down in the app read from it. */
export function AppContexts({
  history,
  frameShortcuts,
  children,
}: {
  history: ComponentProps<typeof NoteHistoryContext>["value"]
  frameShortcuts: readonly string[]
  children: ReactNode
}) {
  return (
    <NoteHistoryContext value={history}>
      <FrameShortcuts value={frameShortcuts}>{children}</FrameShortcuts>
    </NoteHistoryContext>
  )
}
