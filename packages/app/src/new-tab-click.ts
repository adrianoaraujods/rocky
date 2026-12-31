import type { MouseEvent } from "react"

import type { TabPlace } from "./layout.ts"

/**
 * Whether a file opens in a tab of its own, which stays: "beside" puts that in a
 * new panel, right of the focused one, and a place puts it there.
 */
export type NewTab = boolean | "beside" | TabPlace

/**
 * Whether a click, or the Enter that stands for one, asks for a tab that stays:
 * with Ctrl, or Cmd on a Mac, or with the middle button.
 */
export function asksNewTab(event: {
  ctrlKey: boolean
  metaKey: boolean
  button?: number
}): boolean {
  return event.ctrlKey || event.metaKey || event.button === 1
}

/** The handlers of what opens a file when it is clicked. */
export function opensOnClick<E extends Element>(
  open: (newTab: boolean, event: MouseEvent<E>) => void,
) {
  return {
    onClick: (event: MouseEvent<E>) => open(asksNewTab(event), event),
    onAuxClick(event: MouseEvent<E>) {
      if (event.button !== 1) return
      event.preventDefault()
      open(true, event)
    },
    onMouseDown(event: MouseEvent<E>) {
      // Else the page starts to scroll with the pointer.
      if (event.button === 1) event.preventDefault()
    },
  }
}
