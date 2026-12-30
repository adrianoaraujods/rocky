import {
  createContext,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
} from "react"

import { isZoomCommand } from "./app-zoom.tsx"
import { BUILT_IN_PLUGINS, CORE_PLUGIN_ID } from "./plugins.ts"
import {
  buildRegistry,
  type RegisteredKeybinding,
  sidebarCommandEdges,
} from "./registry.ts"
import {
  isMac,
  pressedShortcut,
  sameShortcut,
  shortcutLabel,
} from "./shortcut-keys.ts"

/**
 * Commands whose keys also work while a plugin's page has the focus. A drawing
 * or a spreadsheet has its own use for most others, such as Ctrl+B.
 */
const FRAME_COMMANDS = new Set([
  "new-tab",
  "close-tab",
  "zoom-in",
  "zoom-out",
  "reset-zoom",
])

/**
 * Commands whose keys do nothing in a sidebar that is a drawer over the rest,
 * as what they change is behind it.
 */
const COVERED_COMMANDS = new Set([
  "toggle-source",
  "toggle-hidden-files",
  "new-tab",
  "close-tab",
])

/** Commands whose keys also work in a dialog, which they replace or leave. */
const DIALOG_COMMANDS = new Set([
  "quick-open",
  "command-palette",
  ...sidebarCommandEdges.keys(),
])

/**
 * Whether a key for the command `runs` is left alone. A key held down runs a
 * command once, so that it does not open tab after tab or close every one.
 * Those of the zoom always count: it goes on while its key is held.
 */
export function ignoresKey(
  runs: string,
  { repeat, target }: KeyboardEvent,
): boolean {
  if (isZoomCommand(runs)) return false
  if (repeat) return true
  const dialog =
    target instanceof Element ? target.closest('[role="dialog"]') : null
  if (!dialog) return false
  return dialog.matches("[data-zone]")
    ? COVERED_COMMANDS.has(runs)
    : !DIALOG_COMMANDS.has(runs)
}

/** The plugin whose page has its own zoom, on the same keys. */
const DRAWING_PLUGIN_ID = "excalidraw"

/** The keybindings in the open vault: Rocky's own as they come, without one. */
export const Keybindings = createContext<readonly RegisteredKeybinding[]>(
  buildRegistry(
    BUILT_IN_PLUGINS.filter(({ id }) => id === CORE_PLUGIN_ID),
    [],
  ).keybindings,
)

/** The key of the command `runs` of the file tree, and as it is shown. */
export function useTreeKey(runs: "rename-file" | "delete-file") {
  const key = useContext(Keybindings).find(
    (binding) => binding.scope === "tree" && binding.runs === runs,
  )?.key
  return { key, label: key && shortcutLabel(key) }
}

/** The key that inserts a link in a note's text, if there is one. */
export function linkKeyOf(
  keybindings: readonly RegisteredKeybinding[],
): string | undefined {
  return keybindings.find(
    ({ scope, runs }) => scope === "editor" && runs === "insert-link",
  )?.key
}

/** Whether `event`, heard in a note's text, asks for a link. */
export function asksForLink(
  event: KeyboardEvent,
  keybindings: readonly RegisteredKeybinding[],
): boolean {
  const key = linkKeyOf(keybindings)
  const pressed = pressedShortcut(event)
  if (!key || !pressed || !sameShortcut(key, pressed)) return false
  // On macOS, Ctrl with a letter edits text: Ctrl+K cuts the rest of a line.
  return !(isMac() && event.ctrlKey && !event.metaKey)
}

/**
 * On a field that takes any key as text of its own, such as the one that
 * records a shortcut.
 */
export const TAKES_SHORTCUTS = { "data-takes-shortcuts": "" }

/** The key combinations a plugin's page hands over to the app. */
export const FrameShortcuts = createContext<readonly string[]>([])

/** Those that the page of `pluginId` hands over: a drawing keeps the zoom's. */
export function useFrameShortcuts(pluginId: string): readonly string[] {
  const keys = useContext(FrameShortcuts)
  const keybindings = useContext(Keybindings)
  return useMemo(() => {
    if (pluginId !== DRAWING_PLUGIN_ID) return keys
    const zooms = new Set(
      keybindings.filter(({ runs }) => isZoomCommand(runs)).map((b) => b.key),
    )
    return keys.filter((key) => !zooms.has(key))
  }, [pluginId, keys, keybindings])
}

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
      ctrlKey: parts.includes("mod"),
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
 * They are heard before what has the focus, which can use a key the user chose
 * for something else: Ctrl+Shift+K deletes a line in an editor.
 * Editor-scoped and tree-scoped keys are the editor's and the file tree's own.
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
      const pressed = pressedShortcut(event)
      if (!pressed || event.isComposing) return
      // Behind the sign-in screen, the app is out of use.
      if (windowBody.current?.closest("[inert]")) return
      const binding = bindings.find(({ key }) => sameShortcut(key, pressed))
      if (!binding) return
      // A shell in a terminal owns Ctrl+P, Ctrl+B and the rest; only the
      // Ctrl+Shift combinations (which shells don't use) reach the app, and
      // those of the zoom.
      if (
        event.target instanceof Element &&
        (event.target.closest("[data-takes-shortcuts]") ||
          (event.target.closest("[data-terminal]") &&
            !pressed.startsWith("Mod+Shift+") &&
            !isZoomCommand(binding.runs)))
      ) {
        return
      }
      runCommand.current(binding.runs, event)
      if (event.defaultPrevented) event.stopPropagation()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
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
