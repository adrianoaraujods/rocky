import type { EditorView } from "@codemirror/view"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react"

import { typingElsewhere } from "./jumps.ts"
import type { ViewMode } from "./view-mode.ts"

/** What switches the mode of the note each panel shows. */
export class ModeToggles {
  private readonly byPanel = new Map<string, () => void>()

  /** Registers the note in `panelId`; the function it gives takes it back. */
  register(panelId: string, toggle: () => void): () => void {
    this.byPanel.set(panelId, toggle)
    return () => {
      if (this.byPanel.get(panelId) === toggle) this.byPanel.delete(panelId)
    }
  }

  /** Switches the note in `panelId`, if it shows one. */
  toggle(panelId: string) {
    this.byPanel.get(panelId)?.()
  }
}

/** The panel a note is in, and where it registers. */
export const ModeToggleContext = createContext<
  { panelId: string; toggles: ModeToggles } | undefined
>(undefined)

/**
 * Whether a key for the command is left alone: one held down would have the
 * note flicker, and a dialog keeps the focus.
 */
export function ignoresModeKey({ repeat, target }: KeyboardEvent): boolean {
  return (
    repeat ||
    (target instanceof Element && target.closest('[role="dialog"]') !== null)
  )
}

/**
 * Lets the command switch a note's mode: to source from live preview, and to
 * live preview from any other.
 *
 * Gives a function that then puts the focus in the text, so that typing goes
 * on. Call it once the editor has the new mode, and as an editor opens
 * (`isOpening`), which the command may have been too early for.
 */
export function useModeToggle(
  mode: ViewMode,
  changeMode: (next: "live" | "source") => void,
): (editor: EditorView | null, isOpening?: boolean) => void {
  const place = useContext(ModeToggleContext)
  const wantsFocus = useRef(false)
  useEffect(
    () =>
      place?.toggles.register(place.panelId, () => {
        wantsFocus.current = true
        changeMode(mode === "live" ? "source" : "live")
      }),
    [place, mode, changeMode],
  )
  return useCallback((editor, isOpening = false) => {
    if (!wantsFocus.current || !editor) return
    wantsFocus.current = false
    if (!isOpening || !typingElsewhere()) editor.focus()
  }, [])
}
