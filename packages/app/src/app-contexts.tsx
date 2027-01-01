import type { ComponentProps, ReactNode } from "react"

import { type AppZoom, AppZoomContext } from "./app-zoom.tsx"
import { FileMenuContext } from "./file-menu.tsx"
import { NoteIconsProvider } from "./note-icons.tsx"
import { type OpenPages, OpenPagesContext } from "./open-pages.ts"
import { type OpenTexts, OpenTextsContext } from "./open-texts.ts"
import { type PdfPlaces, PdfPlacesContext } from "./pdf-places.ts"
import { OwnWordsProvider } from "./own-words.tsx"
import { PropertyUsesProvider } from "./property-suggestions.tsx"
import { PropertyTypesProvider } from "./property-types.tsx"
import { SpellingContext } from "./spelling.tsx"
import { type TabActions, TabActionsContext } from "./tab-menu.tsx"
import {
  type TemplateScripts,
  TemplateScriptsContext,
} from "./template-scripts.tsx"
import { NoteHistoryContext, ShowInTreeContext } from "./tab-toolbar.tsx"
import { type PropertyAdds, PropertyAddsContext } from "./use-add-property.ts"
import { FrameShortcuts, Keybindings } from "./use-shortcuts.ts"
import { TabMovesContext } from "./windows/use-tab-moves.tsx"
import { WritingContext } from "./writing/writing-menu.tsx"

/** What parts far down in the app read from it. */
export function AppContexts({
  zoom,
  history,
  showInTree,
  fileMenu,
  tabMoves,
  tabActions,
  frameShortcuts,
  keybindings,
  pdfPlaces,
  spelling,
  writing,
  openTexts,
  openPages,
  propertyAdds,
  templateScripts,
  children,
  ...content
}: {
  zoom: AppZoom | undefined
  history: ComponentProps<typeof NoteHistoryContext>["value"]
  showInTree: ComponentProps<typeof ShowInTreeContext>["value"]
  fileMenu: ComponentProps<typeof FileMenuContext>["value"]
  tabActions: TabActions
  tabMoves: ComponentProps<typeof TabMovesContext>["value"]
  frameShortcuts: readonly string[]
  keybindings: ComponentProps<typeof Keybindings>["value"]
  pdfPlaces: PdfPlaces
  spelling: ComponentProps<typeof SpellingContext>["value"]
  writing: ComponentProps<typeof WritingContext>["value"]
  openTexts: OpenTexts
  openPages: OpenPages
  propertyAdds: PropertyAdds
  templateScripts: TemplateScripts
  children: ReactNode
} & ComponentProps<typeof NoteIconsProvider>) {
  return (
    <AppZoomContext value={zoom}>
      <NoteHistoryContext value={history}>
        <FrameShortcuts value={frameShortcuts}>
          <Keybindings value={keybindings}>
            <ShowInTreeContext value={showInTree}>
              <FileMenuContext value={fileMenu}>
                <TabMovesContext value={tabMoves}>
                  <NoteIconsProvider {...content}>
                    <PropertyUsesProvider {...content}>
                      <PropertyTypesProvider {...content}>
                        <PdfPlacesContext value={pdfPlaces}>
                          <SpellingContext value={spelling}>
                            <OwnWordsProvider {...content}>
                              <WritingContext value={writing}>
                                <OpenTextsContext value={openTexts}>
                                  <OpenPagesContext value={openPages}>
                                    <TabActionsContext value={tabActions}>
                                      <PropertyAddsContext value={propertyAdds}>
                                        <TemplateScriptsContext
                                          value={templateScripts}
                                        >
                                          {children}
                                        </TemplateScriptsContext>
                                      </PropertyAddsContext>
                                    </TabActionsContext>
                                  </OpenPagesContext>
                                </OpenTextsContext>
                              </WritingContext>
                            </OwnWordsProvider>
                          </SpellingContext>
                        </PdfPlacesContext>
                      </PropertyTypesProvider>
                    </PropertyUsesProvider>
                  </NoteIconsProvider>
                </TabMovesContext>
              </FileMenuContext>
            </ShowInTreeContext>
          </Keybindings>
        </FrameShortcuts>
      </NoteHistoryContext>
    </AppZoomContext>
  )
}
