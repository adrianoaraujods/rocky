import "@xterm/xterm/css/xterm.css"

import { useEffect, useRef } from "react"

import type { TerminalController } from "./terminal-controller.ts"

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
    // Follows the panel's size, and the tab being shown after being hidden.
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => controller.fit())
    observer?.observe(container)
    return () => {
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
      className="h-full min-h-0 w-full min-w-0 overflow-hidden p-1"
    />
  )
}
