import type {
  TerminalHost,
  TerminalListener,
  TerminalSession,
} from "@rocky/client"
import { FitAddon } from "@xterm/addon-fit"
import { SerializeAddon } from "@xterm/addon-serialize"
import { Terminal } from "@xterm/xterm"

import { tokenColor } from "./frame-theme.ts"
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
  /** Ends the shell, unless it was handed over, and drops the view. */
  dispose(): void
  /**
   * Lets go of the shell for another window to have the terminal. Undefined
   * when none was started yet. Rejects when the shell stays here.
   */
  handOver(): Promise<MovedTerminal | undefined>
  /** Has the shell again that no other window took. */
  takeBack(): Promise<void>
  /** Resolves once a `moved` terminal has its shell; rejects if it cannot. */
  readonly arrived: Promise<void>
}

/** A terminal on its way from one window to another, as plain data. */
export type MovedTerminal = {
  /** Its shell, for `TerminalHost.take`; none when that ended. */
  id?: number
  /** What it shows, as what prints it. */
  screen: string
  cols: number
  rows: number
}

export type TerminalControllerOptions = {
  host: TerminalHost
  /** The vault folder to start in; "" is the vault root. */
  cwd: string
  theme: Theme
  /** What another window handed over, to go on with. */
  moved?: MovedTerminal
}

const FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace'

/**
 * The colours of the shell's own output: each set is readable on its page
 * (xterm's defaults are made for black, and its yellow and white vanish on
 * white). The page's own colours come from the app's tokens.
 */
const THEMES = {
  light: {
    background: "#ffffff",
    foreground: "#0a0a0a",
    selectionBackground: "#b6d6fd",
    black: "#24292f",
    red: "#cf222e",
    green: "#116329",
    yellow: "#7d4e00",
    blue: "#0969da",
    magenta: "#8250df",
    cyan: "#1b7c83",
    white: "#6e7781",
    brightBlack: "#57606a",
    brightRed: "#a40e26",
    brightGreen: "#1a7f37",
    brightYellow: "#633c01",
    brightBlue: "#0550ae",
    brightMagenta: "#6639ba",
    brightCyan: "#136061",
    brightWhite: "#4b535d",
  },
  dark: {
    background: "#0a0a0a",
    foreground: "#fafafa",
    selectionBackground: "#3b4a63",
    black: "#484f58",
    red: "#ff7b72",
    green: "#3fb950",
    yellow: "#d29922",
    blue: "#58a6ff",
    magenta: "#bc8cff",
    cyan: "#39c5cf",
    white: "#b1bac4",
    brightBlack: "#7d8590",
    brightRed: "#ffa198",
    brightGreen: "#56d364",
    brightYellow: "#e3b341",
    brightBlue: "#79c0ff",
    brightMagenta: "#d2a8ff",
    brightCyan: "#56d4dd",
    brightWhite: "#ffffff",
  },
} as const

/** The terminal's colours, on the page and in the text colour of `element`. */
function terminalTheme(theme: Theme, element: HTMLElement) {
  const colors = THEMES[theme]
  const background =
    tokenColor(element, "--background", colors.background) ?? colors.background
  const foreground =
    tokenColor(element, "--foreground", background) ?? colors.foreground
  return {
    ...colors,
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
  }
}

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
  moved,
}: TerminalControllerOptions): TerminalController {
  const terminal = new Terminal({
    cursorBlink: true,
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    scrollback: 5000,
    theme: THEMES[theme],
    ...(moved && { cols: moved.cols, rows: moved.rows }),
  })
  const fitAddon = new FitAddon()
  terminal.loadAddon(fitAddon)
  const serializer = new SerializeAddon()
  terminal.loadAddon(serializer)

  // xterm draws into a div of its own that moves between containers.
  const element = document.createElement("div")
  element.style.height = "100%"
  element.style.width = "100%"
  terminal.open(element)

  let current = theme
  let session: TerminalSession | undefined
  /** Resolves once the shell started, or could not. */
  let starting: Promise<void> | undefined
  let ended = false
  /** The shell is another window's to take. */
  let handedOver = false
  /** What was moved here is not drawn yet, which it is at its old size. */
  let drawing = moved !== undefined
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

  const listener: TerminalListener = {
    onData: (bytes) => {
      if (!disposed) terminal.write(bytes)
    },
    onExit: (code) => {
      ended = true
      if (!disposed) terminal.write(exitNotice(code))
    },
  }

  /** Has `opened` be the shell, from now on. */
  function use(opened: TerminalSession) {
    if (disposed) {
      void opened.close().catch(() => {})
      return
    }
    session = opened
    const typed = pending
    pending = ""
    if (typed) send(typed)
  }

  async function start() {
    try {
      const { cols, rows } = terminal
      use(await host.open({ cwd, cols, rows, ...listener }))
    } catch (error) {
      ended = true
      const message = error instanceof Error ? error.message : String(error)
      if (!disposed) {
        terminal.write(
          `\r\n\x1b[31mCould not start a shell: ${message}\x1b[0m\r\nClose this tab and open a new terminal to try again.\r\n`,
        )
      }
    }
  }

  async function take(id: number) {
    use(await host.take(id, listener))
    handedOver = false
    // Its program may have another size, and draws itself anew at this one.
    void session?.resize(terminal.cols, terminal.rows).catch(() => {})
  }

  /** Resolves once all that was written is on the screen. */
  const drawn = () =>
    new Promise<void>((resolve) => terminal.write("", resolve))

  async function arrive({ id, screen }: MovedTerminal) {
    terminal.write(screen)
    void drawn().then(() => {
      drawing = false
      if (!disposed) fit()
    })
    if (id === undefined) ended = true
    else await take(id)
  }
  const arrived = moved ? arrive(moved) : Promise.resolve()
  arrived.catch(() => {
    ended = true
  })
  if (moved) starting = arrived.catch(() => {})

  function fit() {
    if (drawing) return
    try {
      fitAddon.fit()
    } catch {
      // Hidden or not laid out yet: the next fit settles it.
    }
  }

  return {
    attach(container) {
      container.append(element)
      // The app's tokens can only be read from inside its page.
      terminal.options.theme = terminalTheme(current, element)
      fit()
      starting ??= start()
    },
    detach() {
      element.remove()
    },
    fit,
    focus() {
      terminal.focus()
    },
    setTheme(next) {
      current = next
      terminal.options.theme = terminalTheme(next, element)
    },
    dispose() {
      if (disposed) return
      disposed = true
      element.remove()
      const open = session
      session = undefined
      if (open && !handedOver) void open.close().catch(() => {})
      terminal.dispose()
    },
    async handOver() {
      if (!starting) return undefined
      await starting
      const open = ended ? undefined : session
      if (open) {
        await open.release()
        handedOver = true
      }
      await drawn()
      return {
        id: open?.id,
        screen: serializer.serialize(),
        cols: terminal.cols,
        rows: terminal.rows,
      }
    },
    async takeBack() {
      if (session && handedOver && !disposed) await take(session.id)
    },
    arrived,
  }
}
