import type { Dialog } from "@base-ui/react/dialog"
import { type RefCallback, useRef } from "react"

/** The same for a menu's popup. */
type FinalFocus = Dialog.Popup.Props["finalFocus"]

/**
 * Where focus goes once a dialog or menu has closed, as props of its popup.
 *
 * A closing popup leaves the page a frame later, or once it has faded. Base UI
 * gives focus back only then, and when told where to does so even if the user
 * has moved on, which would take their typing away from them. Here, focus that
 * was taken elsewhere in the meantime stays there.
 */
export function useFinalFocus(finalFocus: FinalFocus): {
  ref: RefCallback<HTMLElement>
  finalFocus: FinalFocus
} {
  // The last popup, still known as it leaves the page.
  const popup = useRef<HTMLElement>(null)
  const focusAfter: FinalFocus = (closeType) => {
    const active = document.activeElement
    if (active && active !== document.body && !popup.current?.contains(active))
      return false
    return typeof finalFocus === "function"
      ? finalFocus(closeType)
      : finalFocus instanceof Object
        ? finalFocus.current
        : finalFocus
  }
  return {
    ref: (element) => {
      if (element) popup.current = element
    },
    finalFocus: finalFocus === undefined ? undefined : focusAfter,
  }
}
