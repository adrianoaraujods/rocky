import type { ComponentProps, ReactNode } from "react"

import { NoteIconsProvider } from "./note-icons.tsx"
import { NoteHistoryContext } from "./tab-toolbar.tsx"
import { FrameShortcuts } from "./use-shortcuts.ts"

/** What parts far down in the app read from it. */
export function AppContexts({
  history,
  frameShortcuts,
  children,
  ...content
}: {
  history: ComponentProps<typeof NoteHistoryContext>["value"]
  frameShortcuts: readonly string[]
  children: ReactNode
} & ComponentProps<typeof NoteIconsProvider>) {
  return (
    <NoteHistoryContext value={history}>
      <FrameShortcuts value={frameShortcuts}>
        <NoteIconsProvider {...content}>{children}</NoteIconsProvider>
      </FrameShortcuts>
    </NoteHistoryContext>
  )
}
