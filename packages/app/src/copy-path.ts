import type { VaultRef } from "@rocky/client"

import type { PluginPlatform } from "./plugins.ts"
import { messageOf } from "./tab-state.tsx"

/**
 * Gives the system's path of what is at a path of `vault`, with the system's own
 * separators; undefined where the app does not know it.
 */
export function systemPaths(
  vault: VaultRef | undefined,
  platform: PluginPlatform,
): ((path: string) => string) | undefined {
  if (platform !== "desktop" || vault?.kind !== "folder") return undefined
  // Opening a vault gives its folder in Windows' long form, which few programs
  // and no user would type.
  const folder = vault.path
    .replace(/^\\\\\?\\UNC\\/, "\\\\")
    .replace(/^\\\\\?\\/, "")
  const separator = folder.startsWith("/") ? "/" : "\\"
  const start = folder.endsWith(separator) ? folder : folder + separator
  return (path) =>
    start + (separator === "/" ? path : path.replaceAll("/", separator))
}

const FAILURE = /^The path of .* could not be copied: /s

/**
 * Copies `text`, a path of the file or folder at `path` in the vault. What
 * failed is said until a copy works, of this path or another.
 */
export async function copyPath(
  path: string,
  text: string,
  setNotice: (
    next: string | ((shown: string | undefined) => string | undefined),
  ) => void,
): Promise<void> {
  try {
    if (!navigator.clipboard)
      throw new Error("the clipboard needs a page served over HTTPS")
    await navigator.clipboard.writeText(text)
    setNotice((shown) => (shown && FAILURE.test(shown) ? undefined : shown))
  } catch (cause) {
    setNotice(`The path of ${path} could not be copied: ${messageOf(cause)}`)
  }
}
