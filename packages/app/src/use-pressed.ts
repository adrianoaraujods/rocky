import { useState, useSyncExternalStore } from "react"

/** How long after a finger or pen lifts its click may still come, as its own
 * event. */
const TAP_CLICK_MS = 100

let pressed = false
let release: ReturnType<typeof setTimeout> | undefined
const taps = ({ pointerType }: PointerEvent) =>
  pointerType === "touch" || pointerType === "pen"

const listeners = new Set<() => void>()

function setPressed(next: boolean) {
  clearTimeout(release)
  if (pressed === next) return
  pressed = next
  for (const listener of listeners) listener()
}

function onDown(event: PointerEvent) {
  if (event.button === 0) setPressed(true)
}
function onUp(event: PointerEvent) {
  // The click comes next and ends the press, unless there is none.
  clearTimeout(release)
  release = setTimeout(end, taps(event) ? TAP_CLICK_MS : 0)
}
function onMove(event: PointerEvent) {
  // The release went elsewhere: to the system, say, which moved the window.
  if (pressed && event.buttons === 0 && !taps(event)) end()
}
function end() {
  setPressed(false)
}

const EARLY = { capture: true, passive: true }

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("pointerdown", onDown, EARLY)
    window.addEventListener("pointerup", onUp, EARLY)
    window.addEventListener("pointermove", onMove, EARLY)
    window.addEventListener("pointercancel", end, EARLY)
    window.addEventListener("dragstart", end, EARLY)
    window.addEventListener("blur", end)
    // Last of all, so what was clicked is still there for its handlers.
    window.addEventListener("click", end)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    window.removeEventListener("pointerdown", onDown, EARLY)
    window.removeEventListener("pointerup", onUp, EARLY)
    window.removeEventListener("pointermove", onMove, EARLY)
    window.removeEventListener("pointercancel", end, EARLY)
    window.removeEventListener("dragstart", end, EARLY)
    window.removeEventListener("blur", end)
    window.removeEventListener("click", end)
    setPressed(false)
  }
}

/**
 * `value`, or what it was when the pointer went down until it is up again and
 * its click is handled. A list that changes under a press moves what is being
 * pressed away, and the browser then clicks something else, or nothing.
 */
export function useHeldWhilePressed<T>(value: T): T {
  const held = useSyncExternalStore(subscribe, () => pressed)
  const [kept, setKept] = useState<{ value: T }>()
  if (held && !kept) setKept({ value })
  if (!held && kept) setKept(undefined)
  return held && kept ? kept.value : value
}

/** Makes changes that move what shows, but none under a press. */
export type HeldChanges = {
  /** Runs `change` now, or once the pointer is up and its click is handled;
   * settles as it does. */
  run(change: () => void): Promise<void>
  /** Drops those still held. */
  stop(): void
}

/** {@link useHeldWhilePressed} for what React does not draw. */
export function heldChanges(): HeldChanges {
  let held: (() => void)[] = []
  const unsubscribe = subscribe(() => {
    if (pressed) return
    const now = held
    held = []
    for (const change of now) change()
  })
  return {
    run(change) {
      return new Promise((done, failed) => {
        // One that fails does not keep the others from running.
        const now = () => {
          try {
            done(change())
          } catch (cause) {
            failed(cause)
          }
        }
        if (pressed) held.push(now)
        else now()
      })
    },
    stop() {
      held = []
      unsubscribe()
    },
  }
}
