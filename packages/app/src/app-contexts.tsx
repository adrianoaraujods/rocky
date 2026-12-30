import type { ComponentProps, ReactNode } from "react"

import { type AppZoom, AppZoomContext } from "./app-zoom.tsx"
import { FileMenuContext } from "./file-menu.tsx"
import { NoteIconsProvider } from "./note-icons.tsx"
import { type PdfPlaces, PdfPlacesContext } from "./pdf-places.ts"
import { PropertyUsesProvider } from "./property-suggestions.tsx"
import { NoteHistoryContext, ShowInTreeContext } from "./tab-toolbar.tsx"
import { FrameShortcuts, Keybindings } from "./use-shortcuts.ts"

/** What parts far down in the app read from it. */
export function AppContexts({
  zoom,
  history,
  showInTree,
  fileMenu,
  frameShortcuts,
  keybindings,
  pdfPlaces,
  children,
  ...content
}: {
  zoom: AppZoom | undefined
  history: ComponentProps<typeof NoteHistoryContext>["value"]
  showInTree: ComponentProps<typeof ShowInTreeContext>["value"]
  fileMenu: ComponentProps<typeof FileMenuContext>["value"]
  frameShortcuts: readonly string[]
  keybindings: ComponentProps<typeof Keybindings>["value"]
  pdfPlaces: PdfPlaces
  children: ReactNode
} & ComponentProps<typeof NoteIconsProvider>) {
  return (
    <AppZoomContext value={zoom}>
      <NoteHistoryContext value={history}>
        <FrameShortcuts value={frameShortcuts}>
          <Keybindings value={keybindings}>
            <ShowInTreeContext value={showInTree}>
              <FileMenuContext value={fileMenu}>
                <NoteIconsProvider {...content}>
                  <PropertyUsesProvider {...content}>
                    <PdfPlacesContext value={pdfPlaces}>
                      {children}
                    </PdfPlacesContext>
                  </PropertyUsesProvider>
                </NoteIconsProvider>
              </FileMenuContext>
            </ShowInTreeContext>
          </Keybindings>
        </FrameShortcuts>
      </NoteHistoryContext>
    </AppZoomContext>
  )
}
