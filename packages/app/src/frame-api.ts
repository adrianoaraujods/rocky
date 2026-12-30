/**
 * The message API between the app and a `sandboxed-ui` plugin's frame
 * (ADR-0029). The frame is on its own origin and reaches nothing but
 * `postMessage`; every call it makes arrives here, is checked against the
 * permissions in the plugin's manifest, and only then touches the vault, the
 * clipboard or the system. This module is pure (the app passes in what a call
 * may use), so the checks are tested without a browser.
 */

/** What the user chose in the link picker, for a page to link to. */
export type PickedLink = {
  /**
   * As a link in a note names it, in the workspace's form (`Ideas`,
   * `/Work/Ideas.typ`), without the heading.
   */
  target: string
  /**
   * Where it is from the folder of the page's file (`../Work/Ideas.typ`), for a
   * link that other apps follow too. From the vault's root for a tool.
   */
  path: string
  /** What goes after `#`, when a heading was chosen. */
  heading?: string
  /** What to call it: a note's name, or a file's with its extension. */
  name: string
}

/** A web address typed in the link picker, for a page that takes them. */
export type PickedAddress = { address: string }

export type PickLinkOptions = {
  /** A web address can be typed in place of choosing a file. */
  addresses: boolean
}

/** What a link leads to; null for one that does not lead into the vault. */
export type LinkState = "resolved" | "missing" | "ambiguous" | null

/** What a call may use, plus the permissions it is checked against. */
export type FrameHost = {
  /** The manifest's permissions (`vault:read`, `network:<hosts>`, …). */
  permissions: readonly string[]
  readFile(path: string): Promise<Uint8Array | null>
  writeFile(path: string, text: string): Promise<void>
  writeFileBytes(path: string, bytes: Uint8Array): Promise<void>
  writeClipboard(text: string): Promise<void>
  openExternal(url: string): Promise<void>
  /** Has the user choose a file; null when they choose none. */
  pickLink(options: PickLinkOptions): Promise<PickedLink | PickedAddress | null>
  /** What each of `links` leads to, written as for `link.open`. */
  linkStates(links: string[]): Promise<LinkState[]>
  /** What a Markdown note says to embed `place` of the page's file. */
  embedText(place: string): Promise<string>
}

export type FrameErrorCode =
  | "permission-denied"
  | "unknown-method"
  | "invalid-params"
  | "not-found"
  | "failed"

/** A failed call, as the frame hears of it. */
export class FrameCallError extends Error {
  readonly code: FrameErrorCode
  constructor(code: FrameErrorCode, message: string) {
    super(message)
    this.name = "FrameCallError"
    this.code = code
  }
}

/** A call from a frame: `{ rocky: 1, id, method, params }` on the wire. */
export type FrameRequest = {
  id: number | string
  method: string
  params: unknown
}

/** Version of the frame protocol: every message carries `rocky: 1`. */
export const FRAME_PROTOCOL = 1

/** Reads a message from a frame as a request, or undefined when it isn't one. */
export function parseFrameRequest(data: unknown): FrameRequest | undefined {
  if (typeof data !== "object" || data === null) return undefined
  const message = data as Record<string, unknown>
  if (message.rocky !== FRAME_PROTOCOL) return undefined
  if (typeof message.method !== "string") return undefined
  if (typeof message.id !== "number" && typeof message.id !== "string") {
    return undefined
  }
  return { id: message.id, method: message.method, params: message.params }
}

/** The permission each method needs. */
const METHOD_PERMISSIONS = {
  "vault.read": "vault:read",
  "vault.readBytes": "vault:read",
  "vault.write": "vault:write",
  "vault.writeBytes": "vault:write",
  "clipboard.writeText": "clipboard",
  "shell.openExternal": "open-external",
  "links.pick": "link-picker",
  // A page that may read the vault's files can already tell which are there.
  "links.states": "vault:read",
  // The shortest name of its file tells whether another has the same.
  "links.embed": "vault:read",
} as const

type Method = keyof typeof METHOD_PERMISSIONS

function isMethod(method: string): method is Method {
  return Object.hasOwn(METHOD_PERMISSIONS, method)
}

function field(params: unknown, name: string, method: string): string {
  const value =
    typeof params === "object" && params !== null
      ? (params as Record<string, unknown>)[name]
      : undefined
  if (typeof value !== "string") {
    throw new FrameCallError(
      "invalid-params",
      `${method} needs a string "${name}"`,
    )
  }
  return value
}

/** Runs one call from a frame, or throws a `FrameCallError`. */
export async function handleFrameCall(
  method: string,
  params: unknown,
  host: FrameHost,
): Promise<unknown> {
  if (!isMethod(method)) {
    throw new FrameCallError("unknown-method", `Unknown method "${method}"`)
  }
  const permission = METHOD_PERMISSIONS[method]
  if (!host.permissions.includes(permission)) {
    throw new FrameCallError(
      "permission-denied",
      `${method} needs the "${permission}" permission in the plugin's manifest`,
    )
  }
  switch (method) {
    case "vault.read": {
      const path = field(params, "path", method)
      const bytes = await readOrThrow(host, path)
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      } catch {
        throw new FrameCallError("failed", `"${path}" is not UTF-8 text`)
      }
    }
    case "vault.readBytes":
      return readOrThrow(host, field(params, "path", method))
    case "vault.write":
      await host.writeFile(
        field(params, "path", method),
        field(params, "text", method),
      )
      return undefined
    case "vault.writeBytes": {
      const path = field(params, "path", method)
      const bytes = (params as { bytes?: unknown }).bytes
      if (!(bytes instanceof Uint8Array)) {
        throw new FrameCallError(
          "invalid-params",
          `${method} needs "bytes" as a Uint8Array`,
        )
      }
      await host.writeFileBytes(path, bytes)
      return undefined
    }
    case "clipboard.writeText":
      await host.writeClipboard(field(params, "text", method))
      return undefined
    case "shell.openExternal": {
      const url = field(params, "url", method)
      if (!isWebUrl(url)) {
        throw new FrameCallError(
          "invalid-params",
          "Only http, https and mailto links can be opened",
        )
      }
      await host.openExternal(url)
      return undefined
    }
    case "links.pick": {
      const { addresses } = (params ?? {}) as { addresses?: unknown }
      const picked = await host.pickLink({ addresses: addresses === true })
      if (!picked) return null
      if ("address" in picked) return { address: picked.address }
      const { target, path, heading, name } = picked
      return { target, path, ...(heading ? { heading } : {}), name }
    }
    case "links.states": {
      const { links } = (params ?? {}) as { links?: unknown }
      if (
        !Array.isArray(links) ||
        !links.every((link) => typeof link === "string")
      ) {
        throw new FrameCallError(
          "invalid-params",
          `${method} needs "links" as a list of strings`,
        )
      }
      return host.linkStates(links)
    }
    case "links.embed":
      return host.embedText(field(params, "place", method))
  }
}

async function readOrThrow(host: FrameHost, path: string): Promise<Uint8Array> {
  const bytes = await host.readFile(path)
  if (!bytes) {
    throw new FrameCallError("not-found", `"${path}" is not in the vault`)
  }
  return bytes
}

function isWebUrl(text: string): boolean {
  try {
    const { protocol } = new URL(text)
    return (
      protocol === "https:" || protocol === "http:" || protocol === "mailto:"
    )
  } catch {
    return false
  }
}

/** The hosts of the manifest's `network:` permissions. */
function networkHosts(permissions: readonly string[]): string[] {
  return permissions
    .filter((permission) => permission.startsWith("network:"))
    .flatMap((permission) => permission.slice("network:".length).split(","))
    .map((host) => `https://${host}`)
}

/**
 * The Content-Security-Policy the frame's page is given. The page may run
 * its own inline script and style (the bundled UI) and nothing else: no
 * frames, forms or base URLs, and it can fetch only from the hosts of its
 * `network:` permissions, over https. This is what makes the `network`
 * permission real inside the frame; the other permissions are enforced by
 * `handleFrameCall`.
 */
export function frameCsp(permissions: readonly string[]): string {
  const hosts = networkHosts(permissions)
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    `img-src data: blob:${hosts.map((host) => ` ${host}`).join("")}`,
    "font-src data:",
    `connect-src ${hosts.length > 0 ? hosts.join(" ") : "'none'"}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ")
}
