import { createContext, use, useEffect, useReducer, useRef } from "react"

import { hasViewModes, isDrawingTab, type Tab } from "./layout.ts"
import { CarriedViewContext } from "./windows/carried-views.ts"

/** How long a tab that is asked for a property before it shows has to do so. */
const OPENING_MS = 10_000

/** What takes the user to the empty property of the file in each tab. */
export class PropertyAdds {
  private readonly byTab = new Map<string, () => void>()
  private wanted: { tabId: string; until: number } | undefined

  /** Registers what shows in a tab; the function it gives takes it back. */
  register(tabId: string, add: () => void): () => void {
    this.byTab.set(tabId, add)
    const { wanted } = this
    if (wanted?.tabId === tabId) {
      this.wanted = undefined
      if (performance.now() < wanted.until) add()
    }
    return () => {
      if (this.byTab.get(tabId) === add) this.byTab.delete(tabId)
    }
  }

  /** Asks the tab, or what will show in it once it is there. */
  ask(tabId: string) {
    const add = this.byTab.get(tabId)
    this.wanted = add
      ? undefined
      : { tabId, until: performance.now() + OPENING_MS }
    add?.()
  }
}

export const PropertyAddsContext = createContext<PropertyAdds | undefined>(
  undefined,
)

/**
 * Has `go` take the user to the empty property once the tab this is in is asked
 * to. It is called after every render until it says that it is done, for a panel
 * that takes a few to show.
 */
export function useAddProperty(go: () => boolean) {
  const adds = use(PropertyAddsContext)
  const tabId = use(CarriedViewContext)?.tabId
  const wanted = useRef(false)
  const [, again] = useReducer((count: number) => count + 1, 0)
  useEffect(
    () =>
      tabId === undefined
        ? undefined
        : adds?.register(tabId, () => {
            wanted.current = true
            again()
          }),
    [adds, tabId],
  )
  useEffect(() => {
    if (wanted.current && go()) wanted.current = false
  })
}

/** Why the file in `tab` cannot be given a property there; undefined if it can. */
export function whyNoProperties(tab: Tab): string | undefined {
  const { content } = tab
  if (content.type === "plugin-file" && content.source)
    return "This tab shows the source of the file"
  if (
    content.type === "plugin-file" &&
    content.file.path.toLowerCase().endsWith(".excalidraw.md")
  )
    return "The properties of this drawing are in its source"
  return hasViewModes(tab) || isDrawingTab(tab)
    ? undefined
    : "This type of file has no properties"
}
