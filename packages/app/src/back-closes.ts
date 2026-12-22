import { useEffect, useRef } from "react"

// On a phone, Back closes what covers the screen before it leaves the app
// (ADR-0028's drawers and tab switcher). While something is open the page
// holds one extra history entry; going back drops it and closes the thing.
// Android's WebView turns its Back button into the same history step.

const ENTRY = "rockyOverlay"

let close: (() => void) | undefined
/** A step back of our own is under way: its popstate is not the user's. */
let leaving = false

const holdsEntry = () =>
  (window.history.state as Record<string, unknown> | null)?.[ENTRY] === true

function sync() {
  if (leaving) return
  if (close && !holdsEntry()) {
    window.history.pushState({ [ENTRY]: true }, "")
  } else if (!close && holdsEntry()) {
    leaving = true
    window.history.back()
  }
}

function onPopState() {
  if (leaving) {
    leaving = false
    // Something may have opened while the step was under way.
    sync()
    return
  }
  if (holdsEntry()) return
  const closing = close
  close = undefined
  closing?.()
}

let listening = false

/** Makes Back call `onBack` while `open`. One thing is open at a time. */
export function useBackCloses(open: boolean, onBack: () => void): void {
  const latest = useRef(onBack)
  useEffect(() => {
    latest.current = onBack
  })
  useEffect(() => {
    if (!open) return
    if (!listening) {
      listening = true
      window.addEventListener("popstate", onPopState)
    }
    const mine = () => latest.current()
    close = mine
    sync()
    return () => {
      if (close === mine) close = undefined
      // Later, so that one thing replacing another keeps the same entry.
      setTimeout(sync, 0)
    }
  }, [open])
}
