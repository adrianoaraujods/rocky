import type { ComponentProps, ReactNode } from "react"

import { type AppZoom, AppZoomContext } from "./app-zoom.tsx"
import { NoteIconsProvider } from "./note-icons.tsx"
import { NoteHistoryContext } from "./tab-toolbar.tsx"
import { FrameShortcuts, Keybindings } from "./use-shortcuts.ts"

/** What parts far down in the app read from it. */
export function AppContexts({
  zoom,
  history,
  frameShortcuts,
  keybindings,
  children,
  ...content
}: {
  zoom: AppZoom | undefined
  history: ComponentProps<typeof NoteHistoryContext>["value"]
  frameShortcuts: readonly string[]
  keybindings: ComponentProps<typeof Keybindings>["value"]
  children: ReactNode
} & ComponentProps<typeof NoteIconsProvider>) {
  return (
    <AppZoomContext value={zoom}>
      <NoteHistoryContext value={history}>
        <FrameShortcuts value={frameShortcuts}>
          <Keybindings value={keybindings}>
            <NoteIconsProvider {...content}>{children}</NoteIconsProvider>
          </Keybindings>
        </FrameShortcuts>
      </NoteHistoryContext>
    </AppZoomContext>
  )
}
