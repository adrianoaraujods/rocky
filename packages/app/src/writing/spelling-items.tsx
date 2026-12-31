import type { EditorView } from "@codemirror/view"
import { misspelledAt } from "@rocky/editor"
import {
  ContextMenuItem,
  ContextMenuItems,
} from "@rocky/ui/components/context-menu"
import { type ReactNode, use, useEffect, useState } from "react"

import { OwnWordsContext } from "../own-words.tsx"
import { SpellingContext } from "../spelling.tsx"
import { messageOf } from "../tab-state.tsx"
import { replaceWord, type RunHost, type Word } from "./run.ts"

/** The underlined word that the cursor or the selection of `editor` is in. */
export function misspelledWord(editor: EditorView): Word | undefined {
  const { state } = editor
  const span = misspelledAt(state, state.selection.main)
  return span && { editor, ...span, text: state.sliceDoc(span.from, span.to) }
}

/**
 * How long the suggestions may take for the menu to still fit itself to them.
 * After that the pointer may be on its way to an item, which must stay there.
 */
const SOON_MS = 150

type Found = { words: string[]; problem?: string; isLate: boolean }

/** What the menu has first for `word`: suggestions, and to keep it as it is. */
export function useSpellingItems(
  word: Word | undefined,
  tell: RunHost["tell"],
): ReactNode[] {
  const spelling = use(SpellingContext)
  const own = use(OwnWordsContext)
  const [found, setFound] = useState<Found>()
  const isReadOnly = word?.editor.state.readOnly ?? false
  const text = isReadOnly ? undefined : word?.text
  useEffect(() => {
    if (!spelling || text === undefined) return
    let isOpen = true
    const asked = performance.now()
    const show = (words: string[], problem?: string) => {
      const isLate = performance.now() - asked > SOON_MS
      if (isOpen) setFound({ words, problem, isLate })
    }
    spelling
      .suggest(text)
      .then(show, (cause: unknown) => show([], messageOf(cause)))
    return () => {
      isOpen = false
    }
  }, [spelling, text])

  // The menu goes by the place of the item that has the focus, which the
  // suggestions move: the focus has to come to it again, once the menu has
  // counted its items.
  useEffect(() => {
    if (!found) return
    queueMicrotask(() => {
      const item = document.activeElement
      if (
        !(item instanceof HTMLElement) ||
        !item.matches("[data-slot=context-menu] [role^=menuitem]")
      )
        return
      item.blur()
      item.focus({ preventScroll: true })
    })
  }, [found])

  if (!word || !spelling) return []
  const nothing = !found
    ? "Finding suggestions…"
    : found.problem === undefined
      ? "No suggestions"
      : `No suggestions: ${found.problem}`
  return [
    !isReadOnly && (
      <ContextMenuItems
        key="suggestions"
        label="Suggestions"
        // Room for five, whose items are this high.
        className={
          !found || found.isLate
            ? "min-h-35 pointer-coarse:min-h-50"
            : undefined
        }
      >
        {found?.words.length ? (
          found.words.map((suggestion) => (
            <ContextMenuItem
              key={suggestion}
              className="font-medium"
              onClick={() => replaceWord(word, suggestion, tell)}
            >
              {suggestion}
            </ContextMenuItem>
          ))
        ) : (
          <ContextMenuItem disabled>{nothing}</ContextMenuItem>
        )}
      </ContextMenuItems>
    ),
    own && (
      <ContextMenuItem
        key="add-word"
        onClick={() => {
          own.add(word.text).then(
            () => tell(undefined),
            (cause: unknown) =>
              tell(
                `“${word.text}” was not added to the dictionary: ${messageOf(cause)}`,
              ),
          )
        }}
      >
        Add to dictionary
      </ContextMenuItem>
    ),
  ]
}
