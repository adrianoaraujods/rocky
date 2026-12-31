import type { Property, PropertyHiding } from "@rocky/client"
import {
  type FocusEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { isBlank } from "./property-types.tsx"

/** Stands for the fields of a new property, among the keys of the others. */
export const NEW = Symbol("new property")
type Row = string | typeof NEW

/** The handlers of a row, which say when it is being edited. */
type RowFocus = {
  onFocus: (event: FocusEvent<HTMLElement>) => void
  onBlur: (event: FocusEvent<HTMLElement>) => void
}

type HiddenProperties = {
  /** The properties that show, in order. */
  shown: readonly Property[]
  /** Whether the vault hides it, shown now or not. */
  hides: (property: Property) => boolean
  /** Whether the fields of a new property are left out: nothing else shows. */
  newOut: boolean
  /** How many are hidden, or would be if they were not `revealed`. */
  count: number
  revealed: boolean
  toggle: () => void
  /** Shows a property until it has been edited and left. */
  hold: (key: string) => void
  /** Lets a property be hidden while the focus is still on it. */
  release: (key: string) => void
  /** Says that text is typed in a property's field and not entered yet. */
  typing: (key: string, typed: boolean) => void
  focusOf: (row: Row) => RowFocus
}

/** Whether a property that is hidden while empty is hidden. */
const isEmpty = ({ value }: Property) =>
  isBlank(value) || (Array.isArray(value) && value.length === 0)

/**
 * Runs something once the pointer is up and its click is over: what goes away
 * sooner moves what is being clicked from under the pointer.
 */
function useAfterPress(): (run: () => void) => void {
  const pressed = useRef(false)
  const waiting = useRef<(() => void)[]>([])
  useEffect(() => {
    const down = () => {
      pressed.current = true
    }
    const up = () => {
      pressed.current = false
      for (const run of waiting.current.splice(0)) setTimeout(run)
    }
    window.addEventListener("pointerdown", down, true)
    window.addEventListener("pointerup", up, true)
    window.addEventListener("pointercancel", up, true)
    return () => {
      window.removeEventListener("pointerdown", down, true)
      window.removeEventListener("pointerup", up, true)
      window.removeEventListener("pointercancel", up, true)
    }
  }, [])
  return useCallback((run) => {
    if (pressed.current) waiting.current.push(run)
    else setTimeout(run)
  }, [])
}

/**
 * Which of a note's properties its panel leaves out. One that is being edited,
 * is new or `isExposed` shows until that is over.
 */
export function useHiddenProperties({
  properties,
  hidingOf,
  isExposed,
  menuKey,
}: {
  properties: readonly Property[]
  /** When the vault hides a key. */
  hidingOf: (key: string) => PropertyHiding | undefined
  /** Whether a property has to be seen, as for its error. */
  isExposed: (key: string) => boolean
  /** The property whose menu is open. */
  menuKey: string | undefined
}): HiddenProperties {
  const [revealed, setRevealed] = useState(false)
  const [held, setHeld] = useState<ReadonlySet<Row>>(new Set())
  const focused = useRef<Row>(undefined)
  const typed = useRef<string>(undefined)
  const inMenu = useRef(menuKey)
  useLayoutEffect(() => {
    inMenu.current = menuKey
  })
  const afterPress = useAfterPress()

  const hold = (row: Row) =>
    setHeld((now) => (now.has(row) ? now : new Set(now).add(row)))
  const release = (row: Row) =>
    setHeld((now) =>
      now.has(row) ? new Set([...now].filter((one) => one !== row)) : now,
    )
  const hides = (property: Property) => {
    const hiding = hidingOf(property.key)
    return hiding === "always" || (hiding === "empty" && isEmpty(property))
  }
  const shown = properties.filter(
    (property) =>
      revealed ||
      !hides(property) ||
      held.has(property.key) ||
      isExposed(property.key),
  )

  return {
    shown,
    hides,
    newOut: properties.length > 0 && shown.length === 0 && !held.has(NEW),
    count: revealed
      ? properties.filter(hides).length
      : properties.length - shown.length,
    revealed,
    toggle: () => setRevealed(!revealed),
    hold,
    release,
    typing(key, now) {
      if (now) typed.current = key
      else if (typed.current === key) typed.current = undefined
    },
    focusOf: (row) => ({
      onFocus({ target }) {
        focused.current = row
        // On its name one only moves it or opens its menu.
        if (!target.closest("dt")) hold(row)
      },
      onBlur({ currentTarget }) {
        focused.current = undefined
        afterPress(() => {
          const stays =
            focused.current === row ||
            // The whole window lost the focus.
            currentTarget.contains(document.activeElement) ||
            // The link picker, or its menu, gives the focus back.
            typed.current === row ||
            inMenu.current === row
          if (!stays) release(row)
        })
      },
    }),
  }
}

/** What a row of `list` gives the focus to as it goes: a row beside it. */
export function rowBeside(row: Element | null | undefined) {
  const next = (way: "nextElementSibling" | "previousElementSibling") => {
    let at = row?.[way]
    while (at instanceof HTMLElement && at.hidden) at = at[way]
    return at
  }
  return next("nextElementSibling") ?? next("previousElementSibling")
}

/** Moves the focus on from a property that gets hidden with it. */
export function useFocusLeavesHidden(
  list: RefObject<HTMLElement | null>,
  focusFrom: (row: Element) => void,
) {
  useLayoutEffect(() => {
    const row = document.activeElement?.closest("[data-property][hidden]")
    if (row && list.current?.contains(row)) focusFrom(row)
  })
}
