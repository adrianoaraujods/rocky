import type { WorkspaceSettings } from "@rocky/client"

/**
 * Where a shortcut is heard: anywhere in the app, in a note's text, or on a
 * row of the file tree.
 */
export type ShortcutScope = "app" | "editor" | "tree"

export const SHORTCUT_SCOPES: readonly ShortcutScope[] = [
  "app",
  "editor",
  "tree",
]

const SIGN = String.raw`(?:[A-Za-z0-9]|[,./;'[\]\\${"`"}=-])`
/** A letter, digit or sign needs Mod or Alt, as it is also typed. */
const KEY_PATTERN = new RegExp(
  `^(?:Mod\\+(?:Shift\\+)?(?:Alt\\+)?${SIGN}|(?:Shift\\+)?Alt\\+${SIGN}|(?:Mod\\+)?(?:Shift\\+)?(?:Alt\\+)?(?:F(?:[1-9]|1[0-9]|2[0-4])|Delete))$`,
)

/**
 * Whether `key` can be a shortcut, such as `Mod+Shift+G`, `Alt+J` or `F2`.
 * Delete edits text, so it is only one where no text is.
 */
export function isShortcut(
  key: unknown,
  scope: ShortcutScope = "app",
): key is string {
  return (
    typeof key === "string" &&
    KEY_PATTERN.test(key) &&
    (scope === "tree" || !key.endsWith("Delete"))
  )
}

export function sameShortcut(one: string, other: string): boolean {
  return one.toLowerCase() === other.toLowerCase()
}

export function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform)
}

/**
 * The key pressed, as shortcuts name it. With Shift or Alt a key can type
 * something else, such as `!` or `ß`, and with another script every key does:
 * then its place on the keyboard names it. `types` says that the key types a
 * character with AltGr, which is no shortcut.
 *
 * The bridge of a plugin's page runs the text of this function, so it can use
 * nothing from outside it.
 */
export function keyName(key: string, code: string, types: boolean): string {
  if (
    key !== "Dead" &&
    (key.length > 1 || /^[a-z0-9,./;'[\]\\`=-]$/i.test(key))
  )
    return key.toUpperCase()
  if (types) return ""
  // Ctrl++ is Ctrl+= wherever the keyboard has its plus, the numpad's too. A
  // shortcut could not be written with it.
  if (key === "+") return "="
  const place = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code)
  if (place) return place[1] || place[2]
  const signs: Record<string, string> = {
    Comma: ",",
    Period: ".",
    Slash: "/",
    Semicolon: ";",
    Quote: "'",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Backquote: "`",
    Equal: "=",
    Minus: "-",
  }
  return signs[code] || ""
}

/**
 * The shortcut that `event` presses, in the syntax of a manifest, if any. On
 * macOS, Mod is Cmd alone: Ctrl with a letter edits text there, as Ctrl+K does.
 */
export function pressedShortcut(event: {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
  getModifierState(key: string): boolean
}): string | undefined {
  const mac = isMac()
  if (mac && event.ctrlKey) return undefined
  const name = keyName(
    event.key,
    event.code,
    // Option is AltGraph to some browsers on macOS.
    event.getModifierState("AltGraph") && !mac,
  )
  const pressed = [
    ...(event.ctrlKey || event.metaKey ? ["Mod"] : []),
    ...(event.shiftKey ? ["Shift"] : []),
    ...(event.altKey ? ["Alt"] : []),
    name === "DELETE" ? "Delete" : name,
  ].join("+")
  return isShortcut(pressed, "tree") ? pressed : undefined
}

/** The key that `Mod` is, as shown to the user. */
export function modName(): string {
  return isMac() ? "Cmd" : "Ctrl"
}

/** `Mod+Shift+g` as shown to the user: `Ctrl+Shift+G`, or `Cmd+Shift+G`. */
export function shortcutLabel(key: string): string {
  const mod = modName()
  return key
    .split("+")
    .map((part) =>
      part === "Mod" ? mod : part.length === 1 ? part.toUpperCase() : part,
    )
    .join("+")
}

/** The settings that hold the user's own shortcuts. */
export type ShortcutSettings = Pick<
  WorkspaceSettings,
  "shortcuts" | "sidebarShortcuts"
>

/**
 * The user's own shortcuts by command id; null is a shortcut taken away.
 * `sidebarShortcuts` is where Rocky kept them before.
 */
export function ownShortcuts(
  settings: ShortcutSettings | undefined,
): ReadonlyMap<string, string | null> {
  return new Map([
    ...Object.entries(settings?.sidebarShortcuts ?? {}),
    ...Object.entries(settings?.shortcuts ?? {}),
  ])
}

/**
 * `settings` with `key` for `command`: null takes its shortcut away, and
 * undefined gives back the one it came with.
 */
export function withShortcut(
  settings: WorkspaceSettings,
  command: string,
  key: string | null | undefined,
): WorkspaceSettings {
  const { [command]: _was, ...shortcuts } = settings.shortcuts ?? {}
  const { [command]: _old, ...older } = settings.sidebarShortcuts ?? {}
  if (key !== undefined) shortcuts[command] = key
  return withOwn(settings, shortcuts, older)
}

/** `settings` with every command's shortcut as it came. */
export function withoutShortcuts(
  settings: WorkspaceSettings,
): WorkspaceSettings {
  return withOwn(settings, {}, {})
}

function withOwn(
  settings: WorkspaceSettings,
  shortcuts: Record<string, string | null>,
  sidebarShortcuts: Record<string, string>,
): WorkspaceSettings {
  const { shortcuts: _was, sidebarShortcuts: _old, ...rest } = settings
  return {
    ...rest,
    ...(Object.keys(shortcuts).length > 0 && { shortcuts }),
    ...(Object.keys(sidebarShortcuts).length > 0 && { sidebarShortcuts }),
  } as WorkspaceSettings
}
