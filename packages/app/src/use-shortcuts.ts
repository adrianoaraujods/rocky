import { createContext, type RefObject, useEffect, useMemo } from "react"

import type { RegisteredKeybinding } from "./registry.ts"

/**
 * Commands whose keys also work while a plugin's page has the focus. A drawing
 * or a spreadsheet has its own use for most others, such as Ctrl+B.
 */
const FRAME_COMMANDS = new Set(["new-tab", "close-tab"])

/**
 * Commands that a key held down runs once, so that it does not make a note
 * or the file tree flicker, open tab after tab or close every one, and that do
 * nothing behind a dialog.
 */
const ONCE_COMMANDS = new Set([
  "toggle-source",
  "toggle-hidden-files",
  "new-tab",
  "close-tab",
])

/** Whether a key for the command `runs` is left alone. */
export function ignoresKey(
  runs: string,
  { repeat, target }: KeyboardEvent,
): boolean {
  return (
    ONCE_COMMANDS.has(runs) &&
    (repeat ||
      (target instanceof Element && target.closest('[role="dialog"]') !== null))
  )
}

/** The key combinations a plugin's page hands over to the app. */
export const FrameShortcuts = createContext<readonly string[]>([])

/** Presses `shortcut`, such as `Mod+W`, on `target`, as if the app heard it. */
export function pressShortcut(
  target: Element,
  shortcut: string,
  repeat: boolean,
) {
  const parts = shortcut.toLowerCase().split("+")
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: parts.at(-1),
      ctrlKey: true,
      shiftKey: parts.includes("shift"),
      altKey: parts.includes("alt"),
      repeat,
      bubbles: true,
      cancelable: true,
    }),
  )
}

/**
 * Runs the commands whose keys are pressed. The keybindings are what the
 * plugins contribute (ADR-0029; Rocky's own are the core plugin's: Ctrl+O quick
 * open, Ctrl+P commands, Ctrl+B sidebar, with Cmd on macOS). Listening at the
 * window means they also work while CodeMirror has focus; preventing a match's
 * default keeps, for instance, the browser's Print dialog closed for Ctrl+P.
 * Editor-scoped keys are the editor's own.
 *
 * Gives the keys for `FrameShortcuts`.
 */
export function useShortcuts({
  keybindings,
  windowBody,
  changingNow,
  runCommand,
}: {
  keybindings: readonly RegisteredKeybinding[]
  windowBody: RefObject<HTMLElement | null>
  /** Whether the vault is being changed, when no key counts. */
  changingNow: RefObject<boolean>
  runCommand: RefObject<(runs: string, event?: KeyboardEvent) => void>
}): readonly string[] {
  useEffect(() => {
    const bindings = keybindings.filter((binding) => binding.scope === "app")
    function onKeyDown(event: KeyboardEvent) {
      if (changingNow.current) return
      if (!(event.ctrlKey || event.metaKey)) return
      // Behind the sign-in screen, the app is out of use.
      if (windowBody.current?.closest("[inert]")) return
      // A shell in a terminal owns Ctrl+P, Ctrl+B and the rest; only the
      // Shift combinations (which shells don't use) reach the app.
      if (
        !event.shiftKey &&
        event.target instanceof Element &&
        event.target.closest("[data-terminal]")
      ) {
        return
      }
      const key = event.key.toLowerCase()
      const binding = bindings.find((candidate) => {
        const parts = candidate.key.toLowerCase().split("+")
        return (
          parts.at(-1) === key &&
          parts.includes("shift") === event.shiftKey &&
          parts.includes("alt") === event.altKey
        )
      })
      if (binding) runCommand.current(binding.runs, event)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [keybindings, windowBody, changingNow, runCommand])

  return useMemo(
    () =>
      keybindings
        .filter(
          ({ scope, runs }) => scope === "app" && FRAME_COMMANDS.has(runs),
        )
        .map(({ key }) => key),
    [keybindings],
  )
}
