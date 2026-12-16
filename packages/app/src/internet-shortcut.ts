import { isWebUrl } from "./web-address.ts"

export function isInternetShortcut(path: string): boolean {
  return path.toLowerCase().endsWith(".url")
}

/** Shortcut values must be complete web addresses on a single INI line. */
function shortcutUrl(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value) || !isWebUrl(value)) return undefined
  if (Array.from(value).some((char) => char.charCodeAt(0) < 32))
    return undefined
  return new URL(value).href
}

/** Reads just the URL in the InternetShortcut section of an untrusted file. */
export function parseInternetShortcut(bytes: Uint8Array): string | undefined {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8"
  let text: string
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
  let inShortcut = false
  let value: string | undefined
  for (const line of text.split(/\r\n|\n|\r/)) {
    const entry = line.trim()
    if (entry.startsWith("[")) {
      inShortcut = /^\[InternetShortcut\]$/i.test(entry)
      continue
    }
    const match = inShortcut && /^URL\s*=(.*)$/i.exec(entry)
    if (!match) continue
    if (value !== undefined) return undefined
    value = match[1].trim()
  }
  return value === undefined ? undefined : shortcutUrl(value)
}

export function serializeInternetShortcut(value: string): string | undefined {
  const url = shortcutUrl(value)
  return url ? `[InternetShortcut]\r\nURL=${url}\r\n` : undefined
}
