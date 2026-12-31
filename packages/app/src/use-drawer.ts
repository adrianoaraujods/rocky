import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"

import { useBackCloses } from "./back-closes.ts"
import {
  drawerTransform,
  inEdgeZone,
  intent,
  opening,
  type Sample,
  settleDuration,
  settlesOpen,
  velocity,
} from "./drawer-gesture.ts"
import type { SidebarEdge } from "./layout.ts"

const CURVE = "cubic-bezier(0.32, 0.72, 0, 1)"
/** Without movement a drawer fades instead, this fast. */
const FADE = 120
/** Not "": that is `all 0s`, under which a transition under way goes on. */
const IDLE = "none"

export type DrawerOptions = {
  /** The edge of the window it slides out of. */
  edge: SidebarEdge
  /** Whether it is a drawer now: a sidebar is one only on a phone. */
  active: boolean
  open: boolean
  /** Whether a swipe from the edge may open it now. */
  swipeOpens: boolean
  /** Opens without moving: something else already showed it in its place. */
  still?: boolean
  onOpen: () => void
  onClose: () => void
  /** Everything the drawer puts on screen: the scrim and the panel. */
  root: RefObject<HTMLElement | null>
  /** The part that slides; it takes the focus when the drawer opens. */
  panel: RefObject<HTMLElement | null>
  /** What dims the app behind it. */
  scrim: RefObject<HTMLElement | null>
}

/** A finger on the screen that is, or may turn out to be, moving the drawer. */
type Gesture = {
  id: number
  from: Sample
  samples: Sample[]
  /** Whether it can open the drawer, close it, or, caught mid-way, either. */
  ways: "open" | "close" | "both"
  /** What the drawer showed when the finger took it; undefined until then. */
  held?: { shown: number; size: number; at: Sample }
}

// Motion follows a pointer only: what the keyboard starts happens at once.
let keyboardLast = false
let watchingInput = false
function pointerUsed() {
  keyboardLast = false
}
function keyboardUsed() {
  keyboardLast = true
}
function watchInput() {
  if (watchingInput) return
  watchingInput = true
  window.addEventListener("pointerdown", pointerUsed, true)
  window.addEventListener("touchstart", pointerUsed, {
    capture: true,
    passive: true,
  })
  window.addEventListener("keydown", keyboardUsed, true)
}

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

const horizontal = (edge: SidebarEdge) => edge === "left" || edge === "right"

/**
 * Whether something between `target` and `boundary` would scroll under a
 * finger going the drawer's way: it is then scrolling, not moving the drawer.
 */
function scrolls(
  target: Element,
  boundary: Element | null,
  edge: SidebarEdge,
  opens: boolean,
): boolean {
  const x = horizontal(edge)
  const forward = (edge === "left" || edge === "top") === opens
  let element: Element | null = target
  while (element && element !== boundary) {
    const room = x
      ? element.scrollWidth - element.clientWidth
      : element.scrollHeight - element.clientHeight
    if (room > 1) {
      const style = getComputedStyle(element)
      const overflow = x ? style.overflowX : style.overflowY
      const at = x ? element.scrollLeft : element.scrollTop
      if (/auto|scroll/.test(overflow) && (forward ? at > 0 : at < room - 1)) {
        return true
      }
    }
    element = element.parentElement
  }
  return false
}

/**
 * Moves the drawer: places it under a finger, and sends it to one end from
 * wherever it is.
 */
function createMotion(initial: DrawerOptions) {
  let options = initial
  let onHidden: (() => void) | undefined
  const read = () => options
  let shown = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let releasedAt: number | undefined

  const style = (transition: string, opacity = "") => {
    const { panel, scrim } = read()
    if (panel.current) {
      panel.current.style.transition = transition
      panel.current.style.opacity = opacity
    }
    if (scrim.current) scrim.current.style.transition = transition
  }
  const place = (next: number) => {
    const { edge, panel, scrim } = read()
    shown = next
    if (panel.current) {
      panel.current.style.transform = drawerTransform(edge, next)
    }
    if (scrim.current) scrim.current.style.opacity = String(next)
  }
  const size = () => {
    const element = read().panel.current
    if (!element) return 0
    return horizontal(read().edge) ? element.offsetWidth : element.offsetHeight
  }
  /** Stops where the eye sees it, part of the way. */
  const freeze = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
    const { edge, panel } = read()
    const length = size()
    const transform = panel.current && getComputedStyle(panel.current).transform
    if (transform && transform !== "none" && length > 0) {
      const { m41, m42 } = new DOMMatrix(transform)
      const away = Math.abs(horizontal(edge) ? m41 : m42)
      shown = 1 - Math.min(1, away / length)
    }
    style(IDLE)
    place(shown)
  }
  const settle = (target: 0 | 1, speed: number, animated: boolean) => {
    freeze()
    const distance = Math.abs(target - shown) * size()
    const finish = () => {
      timer = undefined
      style(IDLE)
      place(target)
      if (target === 0) onHidden?.()
    }
    if (!animated || distance < 1) {
      finish()
      return
    }
    const still = reducedMotion()
    const duration = still ? FADE : settleDuration(distance, speed)
    if (still && target === 1) {
      place(1)
      style("", "0")
      const { scrim } = read()
      if (scrim.current) scrim.current.style.opacity = "0"
    }
    // The browser takes note of where it starts.
    read().panel.current?.getBoundingClientRect()
    const properties = still ? ["opacity"] : ["transform", "opacity"]
    style(
      properties.map((name) => `${name} ${duration}ms ${CURVE}`).join(", "),
      still ? String(target) : "",
    )
    if (still) {
      const { scrim } = read()
      if (scrim.current) scrim.current.style.opacity = String(target)
    } else place(target)
    timer = setTimeout(finish, duration + 20)
  }
  return {
    /** Takes the latest options; `hidden` is called once it is out of sight. */
    follow: (next: DrawerOptions, hidden: () => void) => {
      options = next
      onHidden = hidden
    },
    place,
    freeze,
    settle,
    size,
    shown: () => shown,
    moving: () => timer !== undefined,
    /** Lets go of the drawer, at a speed towards open in px/ms. */
    release: (speed: number, length: number) => {
      const { open, onOpen, onClose } = read()
      const opens = settlesOpen(shown * length, length, speed)
      if (opens === open) {
        settle(opens ? 1 : 0, speed, true)
        return
      }
      releasedAt = speed
      if (opens) onOpen()
      else onClose()
    },
    /** The speed it was let go at, if a finger is why it now changes. */
    takeRelease: () => {
      const speed = releasedAt
      releasedAt = undefined
      return speed
    },
    reset: () => {
      clearTimeout(timer)
      timer = undefined
      shown = 0
      style(IDLE)
      const { panel, scrim } = read()
      if (panel.current) panel.current.style.transform = ""
      if (scrim.current) scrim.current.style.opacity = ""
    },
  }
}

const FOCUSABLE =
  'a[href], button, input, select, textarea, [contenteditable="true"], iframe, [tabindex]'

function tabStops(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled") &&
      element.closest("[hidden], [inert]") === null &&
      // jsdom has neither layout nor this.
      (element.checkVisibility?.() ?? true),
  )
}

/**
 * Keeps Tab inside `root` and the toasts, which lie over it. A toast that is
 * leaving stays in the page for a moment, and would take the focus with it.
 */
function trapTab(root: HTMLElement, event: KeyboardEvent) {
  const toasts = document.querySelector("[data-sonner-toaster]")
  const staying = toasts
    ? tabStops(toasts).filter((stop) => !stop.closest('[data-removed="true"]'))
    : []
  const groups = [tabStops(root), staying].filter((stops) => stops.length > 0)
  const [first] = groups
  if (!first) return
  const at = document.activeElement as HTMLElement
  const group = groups.findIndex((stops) => stops.includes(at))
  if (group === -1) {
    // From the panel itself, the browser knows what comes next.
    if (!event.shiftKey && root.contains(at)) return
    event.preventDefault()
    first.at(event.shiftKey ? -1 : 0)?.focus()
    return
  }
  const step = event.shiftKey ? -1 : 1
  if (at !== groups[group].at(event.shiftKey ? 0 : -1)) return
  event.preventDefault()
  const next = groups[(group + step + groups.length) % groups.length]
  next.at(event.shiftKey ? -1 : 0)?.focus()
}

/**
 * A modal drawer at an edge of a phone's screen. It follows the finger one to
 * one, and when let go goes on at the finger's speed; a finger can catch it
 * on the way. The scrim (its own button), Escape and Back close it. Focus
 * stays inside while it is open and returns to where it was.
 *
 * Returns whether it is on screen, which it still is while it slides out. The
 * position is written without React, so a move costs no rendering.
 */
export function useDrawer(options: DrawerOptions): boolean {
  const { active, open, root, panel } = options
  const latest = useRef(options)
  useLayoutEffect(() => {
    latest.current = options
  })

  // On screen though not open: dragged part of the way, or sliding out.
  const [lingering, setLingering] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (!open && active) setLingering(true)
  }
  if (!active && lingering) setLingering(false)

  // Changes only through refs, so the listeners below never start over.
  const [motion] = useState(() => createMotion(options))
  useLayoutEffect(() => {
    motion.follow(options, () => setLingering(false))
  })

  useEffect(watchInput, [])

  useLayoutEffect(() => {
    if (!active) {
      motion.reset()
      return
    }
    const speed = motion.takeRelease()
    motion.settle(
      open ? 1 : 0,
      speed ?? 0,
      speed !== undefined || (!keyboardLast && !latest.current.still),
    )
  }, [active, open, motion])
  useEffect(() => () => motion.reset(), [motion])

  // The focus goes in when it opens, unless something in it already took it
  // (a name field), and back to where it was when it closes.
  // Not in a cleanup: React puts the focus back after those.
  const opener = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const container = root.current
    const focused = document.activeElement
    if (active && open) {
      if (container?.contains(focused)) return
      opener.current = focused
      panel.current?.focus({ preventScroll: true })
      return
    }
    const before = opener.current
    opener.current = null
    const lost =
      !focused || focused === document.body || container?.contains(focused)
    if (lost && before instanceof HTMLElement && before.isConnected) {
      before.focus({ preventScroll: true })
    }
  }, [active, open, root, panel])

  useBackCloses(active && open, options.onClose)

  useEffect(() => {
    if (!active || !open) return
    const onKeyDown = (event: KeyboardEvent) => {
      const container = root.current
      if (!container || event.defaultPrevented) return
      // A dialog over the drawer has both keys for itself.
      const covered = [...document.querySelectorAll('[role="dialog"]')].some(
        (dialog) => dialog !== container,
      )
      if (covered) return
      if (event.key === "Tab") trapTab(container, event)
      if (event.key === "Escape") {
        event.preventDefault()
        latest.current.onClose()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [active, open, root])

  // Touch events, not pointer events: only they can keep the browser from
  // scrolling once the finger turns out to be moving the drawer.
  useEffect(() => {
    if (!active) return
    let gesture: Gesture | undefined
    const sample = (event: TouchEvent, touch: Touch): Sample => ({
      x: touch.clientX,
      y: touch.clientY,
      at: event.timeStamp,
    })
    const touchOf = (event: TouchEvent) =>
      [...event.changedTouches].find(({ identifier }) =>
        gesture ? identifier === gesture.id : false,
      )
    /** Ends the gesture; a drawer it held goes on to one end. */
    const end = (now: number, letGo: boolean) => {
      const ended = gesture
      gesture = undefined
      if (!ended) return
      if (ended.held) {
        const { edge } = latest.current
        motion.release(
          letGo ? velocity(edge, ended.samples, now) : 0,
          ended.held.size,
        )
      } else if (ended.ways === "both") {
        // Caught but not moved: it goes on where it was going.
        motion.settle(latest.current.open ? 1 : 0, 0, true)
      }
    }

    const onStart = (event: TouchEvent) => {
      if (gesture || event.touches.length !== 1) {
        end(event.timeStamp, false)
        return
      }
      const now = latest.current
      const { edge } = now
      const touch = event.touches[0]
      const target = event.target
      if (!(target instanceof Element)) return
      const from = sample(event, touch)
      const start = (ways: Gesture["ways"]) => {
        gesture = { id: touch.identifier, from, samples: [from], ways }
      }
      const box = now.panel.current?.getBoundingClientRect()
      const onPanel =
        box !== undefined &&
        from.x >= box.left &&
        from.x <= box.right &&
        from.y >= box.top &&
        from.y <= box.bottom
      if (motion.moving() && onPanel) {
        motion.freeze()
        start("both")
      } else if (now.open) {
        const container = now.root.current
        if (
          container?.contains(target) &&
          !scrolls(target, container, edge, false)
        ) {
          start("close")
        }
      } else if (
        now.swipeOpens &&
        inEdgeZone(edge, from, {
          width: window.innerWidth,
          height: window.innerHeight,
        }) &&
        target.closest("[data-shell]") !== null &&
        // Notes scroll at the window's top and bottom edges anyway; there the
        // drawer wins.
        !(horizontal(edge) && scrolls(target, null, edge, true))
      ) {
        start("open")
      }
    }

    const onMove = (event: TouchEvent) => {
      const touch = touchOf(event)
      if (!gesture || !touch) return
      const { edge } = latest.current
      const now = sample(event, touch)
      if (!gesture.held) {
        // A long press has picked a tab up by now.
        const dragging = document.documentElement.dataset.tabDrag !== undefined
        const { from, ways } = gesture
        const means = (["open", "close"] as const)
          .filter((way) => ways === way || ways === "both")
          .map((way) => intent(edge, way === "open", from, now))
        if (dragging || means.every((meaning) => meaning === "leave")) {
          end(now.at, false)
          return
        }
        if (!means.includes("claim")) return
        if (!latest.current.open && !motion.moving() && motion.shown() === 0) {
          flushSync(() => setLingering(true))
        }
        gesture.held = { shown: motion.shown(), size: motion.size(), at: now }
      }
      if (event.cancelable) event.preventDefault()
      gesture.samples.push(now)
      if (gesture.samples.length > 20) gesture.samples.shift()
      const { shown, size, at } = gesture.held
      if (size === 0) return
      const next = shown + opening(edge, at, now) / size
      motion.place(Math.min(1, Math.max(0, next)))
    }

    const onEnd = (event: TouchEvent) => {
      if (!gesture || !touchOf(event)) return
      // The drawer was caught on its way out: what is under it gets no click.
      if (gesture.ways === "both" && !latest.current.open && event.cancelable) {
        event.preventDefault()
      }
      end(event.timeStamp, true)
    }
    const onCancel = (event: TouchEvent) => {
      if (touchOf(event)) end(event.timeStamp, false)
    }

    const listeners = new AbortController()
    const blocking = { passive: false, signal: listeners.signal }
    window.addEventListener("touchstart", onStart, {
      passive: true,
      signal: listeners.signal,
    })
    window.addEventListener("touchmove", onMove, blocking)
    window.addEventListener("touchend", onEnd, blocking)
    window.addEventListener("touchcancel", onCancel, {
      signal: listeners.signal,
    })
    return () => listeners.abort()
  }, [active, motion])

  return open || lingering
}
