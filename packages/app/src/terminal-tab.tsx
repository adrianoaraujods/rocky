import "@xterm/xterm/css/xterm.css"

import { useEffect, useRef } from "react"

import type { TerminalController } from "./terminal-controller.ts"

/** Below this a terminal has no room for a prompt, so it keeps its size. */
const MIN_FIT_PX = 24

/**
 * A terminal tab's content (issue #99): the controller's xterm view in a box
 * that fits it. The box is marked `data-terminal` so the app's keyboard
 * shortcuts leave the keys to the shell while it has focus.
 */
export function TerminalTab({
  controller,
  active,
}: {
  controller: TerminalController
  /** Whether this tab is showing in its panel. */
  active: boolean
}) {
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = box.current
    if (!container) return
    controller.attach(container)
    let frame = 0
    // Follows the panel's size, and the tab being shown after being hidden.
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(([entry]) => {
            // A panel squeezed to nothing must not shrink the shell with it.
            const { width = 0, height = 0 } = entry?.contentRect ?? {}
            if (width < MIN_FIT_PX || height < MIN_FIT_PX) return
            // Once per frame while a panel is dragged to a new size.
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => controller.fit())
          })
    observer?.observe(container)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      controller.detach()
    }
  }, [controller])

  useEffect(() => {
    if (!active) return
    controller.fit()
    controller.focus()
  }, [active, controller])

  return (
    <div
      ref={box}
      data-terminal
      className="bg-background size-full min-h-0 min-w-0 overflow-hidden px-3 py-2"
    />
  )
}
