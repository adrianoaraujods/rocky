import type { EditorView } from "@codemirror/view"
import { type RefObject, useCallback, useMemo } from "react"

import { mergeFileText, mirrorText, takeFileText } from "./text-change.ts"
import type { ChangeOf } from "./text-merge.ts"
import type { Autosave, Taking } from "./use-autosave.ts"

/**
 * How the editor in `view`, whose saves are `save`, takes what becomes of its
 * file. `readAgain` reads the file that the editor is about to open with.
 */
export function useTaking(
  view: RefObject<EditorView | null>,
  { landed, foreseen, fileText, rebased }: Autosave,
  readAgain?: () => void,
): Taking {
  const takeRewrite = useCallback(
    (next: string, of: ChangeOf) => {
      landed(next)
      const before = fileText()
      if (before === next || foreseen(next)) return
      if (view.current && before !== undefined)
        return rebased(next, of, mergeFileText(view.current, before, next, of))
      rebased(next, of)
      readAgain?.()
    },
    [view, fileText, foreseen, landed, rebased, readAgain],
  )
  return useMemo(
    () => ({
      takeRewrite,
      takeFile(next) {
        if (view.current) takeFileText(view.current, next)
      },
      open: () => view.current !== null,
      mirror(next) {
        if (!view.current) return false
        mirrorText(view.current, next)
        return true
      },
    }),
    [view, takeRewrite],
  )
}
