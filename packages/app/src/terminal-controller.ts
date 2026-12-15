import type { TerminalHost, TerminalSession } from "@rocky/client"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal } from "@xterm/xterm"

import type { Theme } from "./theme.ts"

/**
 * One terminal tab's shell and its xterm.js view (issue #99), owned by the
 * app rather than by the tab's component: a tab dragged to another panel
 * remounts its component, and the shell must not end (or the screen empty)
 * because of that. The controller is created with the tab and disposed
 * when the tab closes.
 */
export interface TerminalController {
  /** Puts the terminal into `container` and fits it; starts the shell on the first call. */
  attach(container: HTMLElement): void
  /** Takes the terminal out of the container it was attached to. */
  detach(): void
  /** Resizes the terminal to its container, which tells the shell. */
  fit(): void
  focus(): void
  setTheme(theme: Theme): void
  /** Ends the shell and drops the view. */
  dispose(): void
}

export type TerminalControllerOptions = {
  host: TerminalHost
  /** The vault folder to start in; "" is the vault root. */
  cwd: string
  theme: Theme
}

const FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace'

const THEMES = {
  light: {
    background: "#ffffff",
    foreground: "#1f2328",
    cursor: "#1f2328",
    cursorAccent: "#ffffff",
    selectionBackground: "#b6d6fd",
  },
  dark: {
    background: "#1b1b1f",
    foreground: "#d8dee9",
    cursor: "#d8dee9",
    cursorAccent: "#1b1b1f",
    selectionBackground: "#3b4a63",
  },
} as const

/** The text for the end of a shell, in the terminal's own screen. */
function exitNotice(code: number | null): string {
  const how =
    code === null || code === 0
      ? "Process completed"
      : `Process completed with exit code ${code}`
  return `\r\n\x1b[2m[${how}. Close the tab to dismiss it.]\x1b[0m\r\n`
}

export function createTerminalController({
  host,
  cwd,
  theme,
}: TerminalControllerOptions): TerminalController {
  const terminal = new Terminal({
    cursorBlink: true,
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    scrollback: 5000,
    theme: THEMES[theme],
  })
  const fitAddon = new FitAddon()
  terminal.loadAddon(fitAddon)

  // xterm draws into a div of its own that moves between containers.
  const element = document.createElement("div")
  element.style.height = "100%"
  element.style.width = "100%"
  terminal.open(element)

  let session: TerminalSession | undefined
  let started = false
  let ended = false
  let disposed = false
  // Keys typed while the shell is still starting.
  let pending = ""

  const send = (data: string) => {
    if (ended || disposed) return
    if (session) void session.write(data).catch(() => {})
    else pending += data
  }
  terminal.onData(send)
  terminal.onResize(({ cols, rows }) => {
    if (session && !ended) void session.resize(cols, rows).catch(() => {})
  })

  // Copy and paste, as terminal emulators do them: Ctrl+C stays the
  // interrupt, so a copy is Ctrl+Shift+C (Cmd+C on macOS) and the browser
  // does the paste (Ctrl+Shift+V, Cmd+V), which xterm sends as typed text.
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") return true
    const key = event.key.toLowerCase()
    const copy =
      key === "c" && ((event.ctrlKey && event.shiftKey) || event.metaKey)
    if (copy) {
      const selection = terminal.getSelection()
      if (selection) void navigator.clipboard?.writeText(selection)
      return false
    }
    const paste =
      key === "v" && ((event.ctrlKey && event.shiftKey) || event.metaKey)
    if (paste) return false
    return true
  })

  async function start() {
    try {
      const opened = await host.open({
        cwd,
        cols: terminal.cols,
        rows: terminal.rows,
        onData: (bytes) => {
          if (!disposed) terminal.write(bytes)
        },
        onExit: (code) => {
          ended = true
          if (!disposed) terminal.write(exitNotice(code))
        },
      })
      if (disposed) {
        void opened.close().catch(() => {})
        return
      }
      session = opened
      if (pending) {
        const typed = pending
        pending = ""
        send(typed)
      }
    } catch (error) {
      ended = true
      const message = error instanceof Error ? error.message : String(error)
      if (!disposed) {
        terminal.write(
          `\r\n\x1b[31mCould not start a shell: ${message}\x1b[0m\r\n`,
        )
      }
    }
  }

  function fit() {
    try {
      fitAddon.fit()
    } catch {
      // Hidden or not laid out yet: the next fit settles it.
    }
  }

  return {
    attach(container) {
      container.append(element)
      fit()
      if (!started) {
        started = true
        void start()
      }
    },
    detach() {
      element.remove()
    },
    fit,
    focus() {
      terminal.focus()
    },
    setTheme(next) {
      terminal.options.theme = THEMES[next]
    },
    dispose() {
      if (disposed) return
      disposed = true
      element.remove()
      const open = session
      session = undefined
      if (open) void open.close().catch(() => {})
      terminal.dispose()
    },
  }
}
