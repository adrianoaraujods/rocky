import type { Client } from "@rocky/client"
import type { FormulaPicture } from "@rocky/excalidraw-frame/formula"
import type { VaultPicture } from "@rocky/excalidraw-frame/picture-file"
import {
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"

import {
  FRAME_PROTOCOL,
  FrameCallError,
  type FrameHost,
  frameCsp,
  handleFrameCall,
  type LinkState,
  parseFrameRequest,
  type PickedAddress,
  type PickedLink,
  type PickLinkOptions,
} from "./frame-api.ts"
import type { VaultItem } from "./drawing-files.ts"
import { createFrameKeys } from "./frame-keys.ts"
import { joinedWrites } from "./joined-writes.ts"
import { tokenColor } from "./frame-theme.ts"
import type { PluginManifest } from "./plugins.ts"
import {
  messageOf,
  SaveFailure,
  TabError,
  TabLoading,
  TabNotice,
} from "./tab-state.tsx"
import type { Theme } from "./theme.ts"
import type { PickerRequest } from "./use-link-picker.ts"
import { keyName } from "./shortcut-keys.ts"
import {
  useFrameShortcuts,
  Keybindings,
  linkKeyOf,
  pressShortcut,
} from "./use-shortcuts.ts"

/** The key that the pages of plugins take for a link. */
const PAGE_LINK_KEY = "Mod+K"

/** What a frame was opened for. */
export type FrameContext =
  | { kind: "tool"; toolId: string }
  /** `readOnly`: the page only shows the file. */
  | { kind: "file"; path: string; readOnly?: boolean }

/**
 * The script every frame gets before the plugin's own: `window.rocky`, the
 * plugin's side of the message API (`frame-api.ts`). Plain script text, since
 * it runs inside the frame, not in the app.
 *
 * Calls go through a port of the page's own, handed to the app with `ready`.
 * The port dies with the page, and no script of the plugin's can get at it, so
 * a page that takes this one's place in the frame has no way to call. What a
 * script could replace to get at it is taken before the plugin's run.
 */
const BRIDGE = `(() => {
  const { port1: port, port2 } = new MessageChannel()
  const send = port.postMessage.bind(port)
  const { apply, getOwnPropertyDescriptor } = Reflect
  const reader = (name) => {
    const { get } = getOwnPropertyDescriptor(MessageEvent.prototype, name)
    return (event) => apply(get, event, [])
  }
  const dataOf = reader("data")
  const sourceOf = reader("source")
  const { preventDefault, stopImmediatePropagation } = Event.prototype
  const pending = new Map()
  const handlers = { init: [], theme: [], vault: [], place: [] }
  const last = {}
  let next = 0
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++next
      pending.set(id, { resolve, reject })
      send({ rocky: ${FRAME_PROTOCOL}, id, method, params })
    })
  // The keys pressed from when the page asks for the link picker until that has
  // the focus are the picker's. Only those the user pressed: a page that could
  // press them itself would choose files on its own.
  let asking
  const keyboard = (name) => {
    const { get } = getOwnPropertyDescriptor(KeyboardEvent.prototype, name)
    return (event) => apply(get, event, [])
  }
  const keyOf = keyboard("key")
  const withCtrl = keyboard("ctrlKey")
  const withMeta = keyboard("metaKey")
  const composes = keyboard("isComposing")
  const repeats = keyboard("repeat")
  const { getModifierState } = KeyboardEvent.prototype
  addEventListener("keydown", (event) => {
    if (!asking || !event.isTrusted || composes(event)) return
    apply(preventDefault, event, [])
    apply(stopImmediatePropagation, event, [])
    const types = apply(getModifierState, event, ["AltGraph"])
    if ((withCtrl(event) || withMeta(event)) && !types) return
    // One held down since before is not meant for the picker.
    if (keyOf(event) === "Enter" && repeats(event)) return
    send({ rocky: ${FRAME_PROTOCOL}, event: "key", key: keyOf(event) })
  }, true)
  // Keys of the app's own, such as Ctrl+W, that it hears while the page has the
  // focus. Only those the user pressed, as above.
  let shortcuts = []
  // The user's key for a link; the page itself listens to Ctrl+K, or Cmd+K.
  let link = "${PAGE_LINK_KEY}"
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
  const codeOf = keyboard("code")
  const withShift = keyboard("shiftKey")
  const withAlt = keyboard("altKey")
  const keyName = ${keyName.toString()}
  addEventListener("keydown", (event) => {
    if (!event.isTrusted || composes(event)) return
    // Ctrl is the system's on macOS, as in pressedShortcut.
    if (isMac && withCtrl(event)) return
    const types = apply(getModifierState, event, ["AltGraph"]) && !isMac
    const name = keyName(keyOf(event), codeOf(event), types)
    const isPressed = (shortcut) => {
      const parts = shortcut.toUpperCase().split("+")
      return (
        parts.at(-1) === name &&
        parts.includes("MOD") === (withCtrl(event) || withMeta(event)) &&
        parts.includes("SHIFT") === withShift(event) &&
        parts.includes("ALT") === withAlt(event)
      )
    }
    const pressed = shortcuts.find(isPressed)
    if (!pressed) {
      if (link === "${PAGE_LINK_KEY}") return
      const asksLink = link !== null && isPressed(link)
      if (!asksLink && !isPressed("${PAGE_LINK_KEY}")) return
      apply(preventDefault, event, [])
      apply(stopImmediatePropagation, event, [])
      if (asksLink)
        event.target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "k",
            code: "KeyK",
            ctrlKey: !isMac,
            metaKey: isMac,
            repeat: repeats(event),
            bubbles: true,
            cancelable: true,
          }),
        )
      return
    }
    apply(preventDefault, event, [])
    apply(stopImmediatePropagation, event, [])
    send({ rocky: ${FRAME_PROTOCOL}, event: "shortcut", key: pressed, repeat: repeats(event) })
  }, true)
  const asked = () => {
    if (!asking) return
    asking = undefined
    send({ rocky: ${FRAME_PROTOCOL}, event: "asked" })
  }
  addEventListener("blur", (event) => {
    if (event.target === window) asked()
  }, true)
  const pick = async (ready, options) => {
    const mine = (asking = {})
    send({ rocky: ${FRAME_PROTOCOL}, event: "asking" })
    // Without the focus, the page hears no keys.
    if (!document.hasFocus()) asked()
    try {
      return (await ready) === false ? null : await call("links.pick", { addresses: options?.addresses === true })
    } finally {
      if (asking === mine) asked()
    }
  }
  // The scripts of a plugin that ships with Rocky.
  const run = (scripts) => {
    for (const text of scripts) {
      const script = document.createElement("script")
      script.textContent = text
      document.body.append(script)
      script.remove()
    }
    send({ rocky: ${FRAME_PROTOCOL}, event: "started" })
  }
  const receive = (message) => {
    if (!message || message.rocky !== ${FRAME_PROTOCOL}) return
    if (message.event === "scripts") return run(message.scripts)
    if (message.event === "shortcuts") {
      shortcuts = message.keys
      link = message.link
      return
    }
    if (message.event) {
      last[message.event] = message
      for (const handler of handlers[message.event] || []) handler(message)
      return
    }
    const waiting = pending.get(message.id)
    if (!waiting) return
    pending.delete(message.id)
    if (message.error) {
      const error = new Error(message.error.message)
      error.code = message.error.code
      waiting.reject(error)
    } else waiting.resolve(message.result)
  }
  port.onmessage = (event) => receive(dataOf(event))
  // Another plugin's frame can post here too. Were it heard, a plugin that may
  // read notes could hand them to one that may use the network.
  addEventListener("message", (event) => {
    const source = sourceOf(event)
    if (source === parent) receive(dataOf(event))
    else if (source !== window) apply(stopImmediatePropagation, event, [])
  }, true)
  // The app hears from this page itself that it is the one that loaded, not
  // from a load event of the plugin's making.
  addEventListener("load", (event) => {
    if (event.isTrusted) send({ rocky: ${FRAME_PROTOCOL}, event: "loaded" })
  }, true)
  window.rocky = {
    protocol: ${FRAME_PROTOCOL},
    call,
    vault: {
      read: (path) => call("vault.read", { path }),
      readBytes: (path) => call("vault.readBytes", { path }),
      write: (path, text) => call("vault.write", { path, text }),
      writeBytes: (path, bytes) => call("vault.writeBytes", { path, bytes }),
    },
    clipboard: { writeText: (text) => call("clipboard.writeText", { text }) },
    shell: { openExternal: (url) => call("shell.openExternal", { url }) },
    links: {
      pick,
      states: (links) => call("links.states", { links }),
      embed: (place) => call("links.embed", { place }),
    },
    // "init" ({ context, theme, linkColors }), "theme" ({ theme, linkColors }),
    // "vault" (files may have changed) and "place" ({ place }, where in the file
    // a followed link leads, as after its #); a handler added late still hears
    // the last message of its kind.
    on(event, handler) {
      if (!handlers[event]) return
      handlers[event].push(handler)
      if (last[event]) handler(last[event])
    },
  }
  parent.postMessage({ rocky: ${FRAME_PROTOCOL}, event: "ready" }, "*", [port2])
})()`

/**
 * Takes away what a Content-Security-Policy leaves a plugin to reach other
 * computers with: WebRTC, and frames inside its own, whose pages would have
 * WebRTC again. It runs before the plugin's scripts. A frame inside goes before
 * its page starts; this is a hurdle rather than a wall (ADR-0029).
 */
const SHUT_IN = `(() => {
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"])
    delete window[name]
  const inner = "iframe, frame, object, embed, fencedframe"
  const { apply } = Reflect
  const { remove } = Element.prototype
  const { forEach } = NodeList.prototype
  const { attachShadow } = Element.prototype
  const { observe } = MutationObserver.prototype
  const watch = (root, find) => {
    const clear = () =>
      apply(forEach, apply(find, root, [inner]), [(element) => apply(remove, element, [])])
    const observer = new MutationObserver(clear)
    apply(observe, observer, [root, { childList: true, subtree: true }])
  }
  watch(document, Document.prototype.querySelectorAll)
  Element.prototype.attachShadow = function (options) {
    const root = apply(attachShadow, this, [options])
    watch(root, DocumentFragment.prototype.querySelectorAll)
    return root
  }
  // These make shadow roots that nothing else sees.
  delete Element.prototype.setHTMLUnsafe
  delete ShadowRoot.prototype.setHTMLUnsafe
})()`

/** The folder of `entry` ("" at the plugin's root). */
function folderOf(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? "" : path.slice(0, slash + 1)
}

/** `href` as a path inside the plugin's folder, or undefined when it is not one. */
function localPath(base: string, href: string): string | undefined {
  if (/^([a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(href)) return undefined
  const parts: string[] = []
  for (const part of `${base}${href.split(/[?#]/)[0]}`.split("/")) {
    if (part === "..") {
      if (parts.length === 0) {
        throw new Error(`"${href}" is outside the plugin folder`)
      }
      parts.pop()
    } else if (part !== "." && part !== "") parts.push(part)
  }
  return parts.join("/")
}

/**
 * The page a frame loads: the plugin's entry page with its own scripts and
 * stylesheets inlined (the frame has no origin to load them from), a
 * Content-Security-Policy for its permissions, and the `window.rocky`
 * bridge, both ahead of anything the plugin ships. Fails when the entry page
 * or a file it names is missing, or a path leaves the plugin's folder.
 */
export async function buildFrameDocument(options: {
  entry: string
  permissions: readonly string[]
  /** The text of a file in the plugin's folder, or null. */
  read: (path: string) => Promise<string | null>
  /** Ships with Rocky, which vouches for its scripts. */
  builtIn?: boolean
  /**
   * Takes the scripts the entry page names, for a page that is sent them once
   * it is there. Browsers take several times as long over a page with
   * megabytes of script in it.
   */
  takeScript?: (text: string) => void
}): Promise<string> {
  const { entry, permissions, read, builtIn = false, takeScript } = options
  const base = folderOf(entry)
  const source = await read(entry)
  if (source === null) {
    throw new Error(`The plugin has no ${entry} to show.`)
  }
  const doc = new DOMParser().parseFromString(source, "text/html")
  const readLocal = async (href: string) => {
    const path = localPath(base, href)
    if (path === undefined) return undefined
    const text = await read(path)
    if (text === null) throw new Error(`The plugin has no ${path}.`)
    return text
  }
  for (const script of doc.querySelectorAll("script[src]")) {
    const text = await readLocal(script.getAttribute("src") ?? "")
    if (text === undefined) continue
    if (takeScript) {
      takeScript(text)
      script.remove()
      continue
    }
    script.removeAttribute("src")
    script.textContent = text.replaceAll("</script", "<\\/script")
  }
  for (const link of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
    const text = await readLocal(link.getAttribute("href") ?? "")
    if (text === undefined) continue
    const style = doc.createElement("style")
    style.textContent = text.replaceAll("</style", "<\\/style")
    link.replaceWith(style)
  }
  const bridge = doc.createElement("script")
  bridge.textContent = builtIn ? BRIDGE : `${SHUT_IN};${BRIDGE}`
  const policy = doc.createElement("meta")
  policy.setAttribute("http-equiv", "Content-Security-Policy")
  policy.setAttribute("content", frameCsp(permissions))
  doc.head.prepend(policy, bridge)
  return `<!doctype html>${doc.documentElement.outerHTML}`
}

/**
 * How long the host waits for a frame to acknowledge a flush request before it
 * says that the frame is still saving.
 */
export const FRAME_FLUSH_TIMEOUT_MS = 3000

/** A page could not save, for the reason in the message. */
export class FrameSaveError extends Error {
  /** Done once the page has saved, or it is gone or its edits dropped. */
  readonly saved: Promise<void>
  constructor(message: string, saved: Promise<void>) {
    super(message)
    this.name = "FrameSaveError"
    this.saved = saved
  }
}

/** A page did not finish saving in `FRAME_FLUSH_TIMEOUT_MS`. It may yet. */
export class StillSavingError extends Error {
  /**
   * Done as the save is, or once the page is gone or its edits dropped; fails
   * with a `FrameSaveError` when the save does.
   */
  readonly saved: Promise<void>
  constructor(saved: Promise<void>) {
    super("The page is still saving.")
    this.name = "StillSavingError"
    this.saved = saved
    // Whoever was told of the delay need not wait for its end.
    saved.catch(() => {})
  }
}

/** How the app reaches the edits a page has yet to save. */
export type FrameSaves = {
  /**
   * Has the page save what it still holds; done once the page says it has. It
   * fails with a `FrameSaveError` when the page reports a failure, and with a
   * `StillSavingError` when it has not answered in time.
   */
  flush: () => Promise<void>
  /** Whether the page is known to have edits that are not in its file. */
  unsaved: () => boolean
  /**
   * Makes an edit of what is typed in a field beside the page, and not entered
   * yet, before the page goes away.
   */
  enterField?: () => void
  /** Opens the box for a new formula, in a drawing that can be edited. */
  insertFormula?: () => void
}

/**
 * How long after a frame has loaded the plugin's own page may take to say that
 * it is the one. It said so before the frame did, so only the message is late.
 */
export const FRAME_LOADED_TIMEOUT_MS = 2000

/**
 * What a frame can promise about the work it still holds. A page that keeps
 * edits behind a debounce announces `drawing.flushable` once it listens for
 * `drawing.flush` requests; the host then asks it to save before the frame is
 * removed and waits for `drawing.flushed` (with `error` when saving failed).
 * A page that never announces is never asked or waited for.
 *
 * With `drawing.saves` a page says whether it holds edits that are not in its
 * file (`unsaved`), and why the last save failed (`error`), as either changes.
 * Those keep a temporary tab, unless it says that they may be none of the
 * user's (`edited: false`).
 */
const FLUSHABLE_EVENT = "drawing.flushable"
const FLUSH_EVENT = "drawing.flush"
const FLUSHED_EVENT = "drawing.flushed"
const SAVES_EVENT = "drawing.saves"

/**
 * A page that shows links of its own to notes or the web announces the one the
 * user pressed. Only a host that passes `onOpenLink` hears of it.
 */
const LINK_EVENT = "link.open"

/**
 * A page tells where the user is in its file, in words of its own (`view`, a
 * string). A page opened anew for the same file gets that with `init`.
 */
const VIEW_EVENT = "page.view"

/**
 * A page with a menu announces that the user asked there for the properties of
 * its file. Only a host that passes `onOpenProperties` hears of it.
 */
const PROPERTIES_EVENT = "properties.open"

/**
 * A page that can hold formulas says so once it takes them (`formula.ready`),
 * and asks for the box to write one in with `formula.open`: for a new one, or
 * with the `element` it is in now and its `source`. The app sends the picture
 * of what was written with `formula.place`, which the page answers with
 * `formula.placed` (with `error` when it could not).
 */
const FORMULA_READY_EVENT = "formula.ready"
const FORMULA_OPEN_EVENT = "formula.open"
const FORMULA_PLACE_EVENT = "formula.place"
const FORMULA_PLACED_EVENT = "formula.placed"

/** A formula to write: a new one, or the one in `element`. */
export type FormulaRequest = { element?: string; source: string }

/**
 * The page of a drawing that can hold files of the vault says so once it takes
 * them (`files.ready`), is told if there is a vault (`files.vault`), and asks with `picture.pick` for the user to choose an
 * image. The app sends files to put in the drawing with `files.place`, answered
 * as formulas are, and with `pictures.show` those in it as they are now.
 */
const FILES_READY_EVENT = "files.ready"
const FILES_VAULT_EVENT = "files.vault"
const PICTURE_PICK_EVENT = "picture.pick"
const FILES_PLACE_EVENT = "files.place"
const FILES_PLACED_EVENT = "files.placed"
const PICTURES_SHOW_EVENT = "pictures.show"

/** The page of a drawing, as the app puts things in it. */
export type DrawingPage = {
  /** Puts a formula in the drawing; done once it is there. */
  placeFormula(
    picture: FormulaPicture,
    element: string | undefined,
  ): Promise<void>
  /** Puts files in the drawing, around `at` in the frame or in its middle. */
  placeFiles(
    items: readonly VaultItem[],
    at: { x: number; y: number } | undefined,
  ): Promise<void>
  /** Has the drawing show pictures of the vault as they are now. */
  showPictures(pictures: readonly VaultPicture[]): void
}

/** A link pressed in a frame, exactly as the page has it: nothing is checked. */
export type FrameLink = {
  link: string
  /** Held with Ctrl or Cmd, or of the middle button: a new tab is asked for. */
  beside: boolean
  /** Held with Shift. */
  system: boolean
  /** Where it was pressed, on the app's page. */
  place: Pick<Element, "getBoundingClientRect">
}

function readFrameLink(
  data: Record<string, unknown>,
  frame: Element,
): FrameLink | undefined {
  const { link, beside, system, x, y } = data
  if (typeof link !== "string") return undefined
  const { left, top } = frame.getBoundingClientRect()
  const at = new DOMRect(left + (Number(x) || 0), top + (Number(y) || 0))
  return {
    link,
    beside: beside === true,
    system: system === true,
    place: { getBoundingClientRect: () => at },
  }
}

/** Why the page could not save, when that is what `data` tells. */
function readSaveError({ error }: Record<string, unknown>): string | undefined {
  if (error === undefined) return undefined
  return typeof error === "string" ? error : "The page did not say why."
}

/** The colours links have in the app, as `#rrggbb`. */
function linkColors(element: Element) {
  const color = (token: `--${string}`) =>
    tokenColor(
      element,
      token,
      tokenColor(element, "--background", "#ffffff") ?? "#ffffff",
    )
  return {
    resolved: color("--primary"),
    missing: color("--destructive"),
    ambiguous: color("--warning"),
  }
}

/** The files of a built-in plugin's page, by path inside its folder. */
export type FramePageFiles = Readonly<Record<string, string>>

export type PluginFrameProps = {
  plugin: PluginManifest
  client: Pick<
    Client,
    "readFile" | "writeFile" | "writeFileBytes" | "readPluginFile"
  >
  context: FrameContext
  /** Where in its file the page goes; each new object is a place to go to. */
  place?: { place: string }
  /** Keeps where the user is, for the page that takes this one's place. */
  view?: RefObject<string | undefined>
  theme: Theme
  /**
   * Where the page comes from when the plugin ships inside Rocky and so has
   * no folder in the vault; without it the page is read from the plugin's
   * folder in the vault (`readPluginFile`).
   */
  pageFiles?: () => Promise<FramePageFiles>
  /** Opens a link outside Rocky; a new browser tab by default. */
  openExternal?: (url: string) => Promise<void> | void
  /** The frame wrote the vault file at `path`. */
  onVaultWrite?: (path: string) => void
  /**
   * The user edited the file the frame was opened for: the page says that it
   * holds edits, or saves the file.
   */
  onEdit?: () => void
  /**
   * Hands over the frame's saves. When one fails, or takes too long, the frame
   * offers to drop its edits, so that a page that cannot save does not keep its
   * tab open for good. The flush of a frame that does not take part, or whose
   * edits were dropped, is done at once. Called with `undefined` when the frame
   * goes away. The frame, and the vault bridge its save goes through, stay in
   * place until the caller removes this component.
   */
  registerSaves?: (saves: FrameSaves | undefined) => void
  /**
   * There while the page cannot save because another program changed its file:
   * has its next save replace that.
   */
  onSaveOver?: () => Promise<void>
  /** The page says that it holds no edits, any more or yet. */
  onNoEdits?: () => void
  /** Opens a link the user pressed in the page, once it is found safe. */
  onOpenLink?: (link: FrameLink) => void
  /** Shows the properties of the file, which the page's menu was asked for. */
  onOpenProperties?: () => void
  /** Opens the box to write a formula in, which the page asked for. */
  onOpenFormula?: (request: FormulaRequest) => void
  /** Is given what puts things in the page's drawing, until it is gone. */
  registerDrawing?: (page: DrawingPage | undefined) => void
  /** The page is there to be sent the pictures of the vault in its drawing. */
  onFilesReady?: () => void
  /** Has the user choose an image of the vault to put in the drawing. */
  onPickPicture?: () => void
  /**
   * Has the user choose a file for the page to link to; `null` when they choose
   * none. `signal` tells when the page is gone.
   */
  onPickLink?: (
    signal: AbortSignal,
    ready: PickerRequest["ready"],
    options: PickLinkOptions,
  ) => Promise<PickedLink | PickedAddress | null>
  /** Tells what the links of the page lead to. */
  onLinkStates?: (links: string[]) => Promise<LinkState[]>
  /** Tells what a Markdown note says to embed a place in the page's file. */
  onEmbedText?: (place: string) => Promise<string>
  /** Changes when files of the vault may have, which the page is told. */
  vaultRevision?: number
  /** Changes when the app's colours may have, besides the theme. */
  styleKey?: string
}

/**
 * A `sandboxed-ui` plugin's page in a frame (ADR-0029). The frame has its own
 * origin (`sandbox` without `allow-same-origin`), so it cannot reach the app's
 * page, its storage or Tauri's IPC; its only way out is `postMessage`, and
 * each call is checked against the manifest's permissions. Calls count only
 * through the port of the page Rocky built. Once another page is in the frame,
 * whatever it is, the frame is removed and the user is told.
 */
export function PluginFrame({
  plugin,
  client,
  context,
  place,
  view,
  theme,
  pageFiles,
  openExternal,
  onVaultWrite,
  onEdit,
  registerSaves,
  onSaveOver,
  onNoEdits,
  onOpenLink,
  onOpenProperties,
  onOpenFormula,
  registerDrawing,
  onFilesReady,
  onPickPicture,
  onPickLink,
  onLinkStates,
  onEmbedText,
  vaultRevision = 0,
  styleKey = "",
}: PluginFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null)
  const appKeys = useFrameShortcuts(plugin.id)
  const linkKey = linkKeyOf(useContext(Keybindings)) ?? null
  // Ctrl+K stays what the page makes of it when that is no link.
  const pageLink = plugin.permissions.includes("link-picker")
    ? linkKey
    : PAGE_LINK_KEY
  const shortcuts = useMemo(
    () => ({ keys: appKeys, link: pageLink }),
    [appKeys, pageLink],
  )
  // Whether the page announced that it saves on request, and the requests
  // it has not answered yet.
  const flushable = useRef(false)
  const nextFlush = useRef(0)
  const flushing = useRef(
    new Map<string, { settle: (error?: string) => void }>(),
  )
  // Whether the page takes formulas and files, and those it has not answered
  // for yet.
  const takesThings = useRef(false)
  const placing = useRef(new Map<string, (error?: string) => void>())
  // Whether one of them has been waited for in vain.
  const [stalled, setStalled] = useState(false)
  // Why the page could not save, while its edits are still only there.
  const [failure, setFailure] = useState<string>()
  const failing = useRef(false)
  // Whether the page says that it holds edits.
  const holding = useRef(false)
  const awaitingSave = useRef(new Set<() => void>())
  // The page built for one plugin entry and permission set (`pageKey`); a
  // result for another key is stale and is not shown.
  const [built, setBuilt] = useState<{
    key: string
    html?: string
    error?: string
  }>()
  // Which page the frame has loaded and started: a large plugin takes a moment
  // to do so, and the app's own loading state covers it until then.
  const [loadedPage, setLoadedPage] = useState<string>()
  // The page that was closed because another one took its place.
  const [closedPage, setClosedPage] = useState<string>()
  // What the frame's load event does, set along with the current page's bridge.
  const onFrameLoad = useRef<() => void>(undefined)
  // The scripts the page is sent once it has loaded (`pageFiles` only).
  const pageScripts = useRef<string[]>([])
  // The app's end of the page's port.
  const sendToPage = useRef<(message: unknown) => void>(undefined)
  // Counts the tries at building the page; a new one builds it again.
  const [attempt, setAttempt] = useState(0)
  // What a message handler reads without being re-created on every render.
  const live = useRef({
    shortcuts,
    client,
    context,
    place,
    view,
    theme,
    pageFiles,
    openExternal,
    onVaultWrite,
    onEdit,
    registerSaves,
    onNoEdits,
    onOpenLink,
    onOpenProperties,
    onOpenFormula,
    onFilesReady,
    onPickPicture,
    onPickLink,
    onLinkStates,
    onEmbedText,
  })
  useEffect(() => {
    live.current = {
      shortcuts,
      client,
      context,
      place,
      view,
      theme,
      pageFiles,
      openExternal,
      onVaultWrite,
      onEdit,
      registerSaves,
      onNoEdits,
      onOpenLink,
      onOpenProperties,
      onOpenFormula,
      onFilesReady,
      onPickPicture,
      onPickLink,
      onLinkStates,
      onEmbedText,
    }
  })

  /** What failed to save is saved, or gone. */
  const recovered = useCallback(() => {
    failing.current = false
    setFailure(undefined)
    const waiting = [...awaitingSave.current]
    awaitingSave.current.clear()
    for (const done of waiting) done()
  }, [])

  const failed = useCallback((error: string) => {
    failing.current = true
    setFailure(error)
  }, [])

  const flush = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    const requests = flushing.current
    flush.current = async () => {
      const target = frame.current?.contentWindow
      if (!flushable.current || !target) return
      const requestId = `flush-${++nextFlush.current}`
      const saved = new Promise<void>((resolve, reject) => {
        const settle = (error?: string) => {
          requests.delete(requestId)
          if (requests.size === 0) setStalled(false)
          if (error === undefined) {
            resolve()
            return
          }
          failed(error)
          reject(
            new FrameSaveError(
              error,
              new Promise((done) => awaitingSave.current.add(done)),
            ),
          )
        }
        requests.set(requestId, { settle })
      })
      target.postMessage(
        { rocky: FRAME_PROTOCOL, event: FLUSH_EVENT, requestId },
        "*",
      )
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          setStalled(true)
          reject(new StillSavingError(saved))
        }, FRAME_FLUSH_TIMEOUT_MS)
      })
      try {
        await Promise.race([saved, late])
      } finally {
        clearTimeout(timer)
      }
    }
    live.current.registerSaves?.({
      flush: () => flush.current(),
      unsaved: () => holding.current || failing.current || requests.size > 0,
    })
    return () => {
      live.current.registerSaves?.(undefined)
      // Nothing is left to answer: whoever waits goes on.
      for (const request of requests.values()) request.settle()
      recovered()
    }
  }, [recovered, failed])

  useEffect(() => {
    const requests = placing.current
    const ask = async (event: string, what: object) => {
      const target = frame.current?.contentWindow
      if (!takesThings.current || !target)
        throw new Error("The drawing is still opening. Try again in a moment.")
      const requestId = `place-${++nextFlush.current}`
      await new Promise<void>((resolve, reject) => {
        requests.set(requestId, (error) => {
          requests.delete(requestId)
          if (error === undefined) resolve()
          else reject(new Error(error))
        })
        target.postMessage(
          { rocky: FRAME_PROTOCOL, event, requestId, ...what },
          "*",
        )
      })
    }
    registerDrawing?.({
      placeFormula: (picture, element) =>
        ask(FORMULA_PLACE_EVENT, { picture, element }),
      placeFiles: (items, at) => ask(FILES_PLACE_EVENT, { items, at }),
      showPictures(pictures) {
        // One that is not ready asks for them once it is.
        if (!takesThings.current) return
        frame.current?.contentWindow?.postMessage(
          { rocky: FRAME_PROTOCOL, event: PICTURES_SHOW_EVENT, pictures },
          "*",
        )
      },
    })
    return () => registerDrawing?.(undefined)
  }, [registerDrawing])

  const { id, entry = "index.html", permissions } = plugin
  const permissionsKey = permissions.join("\0")
  const pageKey = `${id}\0${entry}\0${permissionsKey}\0${attempt}`
  useEffect(() => {
    let current = true
    const source = live.current.pageFiles
    const scripts: string[] = []
    const reader = source
      ? source().then((files) => async (path: string) => files[path] ?? null)
      : Promise.resolve((path: string) =>
          live.current.client.readPluginFile(id, path),
        )
    reader
      .then((read) =>
        buildFrameDocument({
          entry,
          permissions: permissionsKey ? permissionsKey.split("\0") : [],
          read,
          builtIn: source !== undefined,
          takeScript: source && ((text) => scripts.push(text)),
        }),
      )
      .then(
        (html) => {
          if (!current) return
          pageScripts.current = scripts
          setBuilt({ key: pageKey, html })
        },
        (cause: unknown) =>
          current &&
          setBuilt({
            key: pageKey,
            error: messageOf(cause),
          }),
      )
    return () => {
      current = false
    }
  }, [id, entry, permissionsKey, pageKey])

  useEffect(() => {
    // The page's own file is told apart by who shows it (`frameFile`).
    const filesFor = (path: string) => {
      const shown = live.current.context
      return shown.kind === "file" && shown.path === path
        ? live.current.client
        : pageWrites
    }
    const newWrites = () =>
      joinedWrites({
        readFile: (path) => live.current.client.readFile(path),
        writeFile: (path, text) => live.current.client.writeFile(path, text),
        writeFileBytes: (path, bytes) =>
          live.current.client.writeFileBytes(path, bytes),
      })
    let pageWrites = newWrites()
    let page = new AbortController()
    const writing = (path: string) => {
      const { context: opened, onEdit: edited } = live.current
      if (opened.kind === "file" && opened.path === path) edited?.()
    }
    const host: FrameHost = {
      permissions: permissionsKey ? permissionsKey.split("\0") : [],
      readFile: (path) => filesFor(path).readFile(path),
      async writeFile(path, text) {
        writing(path)
        await filesFor(path).writeFile(path, text)
        live.current.onVaultWrite?.(path)
      },
      async writeFileBytes(path, bytes) {
        writing(path)
        await filesFor(path).writeFileBytes(path, bytes)
        live.current.onVaultWrite?.(path)
      },
      writeClipboard: (text) => navigator.clipboard.writeText(text),
      async openExternal(url) {
        const open = live.current.openExternal
        if (open) await open(url)
        else window.open(url, "_blank", "noopener,noreferrer")
      },
      async pickLink(options) {
        const pick = live.current.onPickLink
        if (!pick) throw new Error("There is no vault here to link to")
        const { signal } = page
        const mine = keys
        const picked = await pick(signal, mine.ready, options).finally(
          mine.over,
        )
        // The user goes on where they were.
        if (!signal.aborted) frame.current?.focus()
        return picked
      },
      async linkStates(links) {
        const statesOf = live.current.onLinkStates
        if (!statesOf) throw new Error("There is no vault here to look in")
        return statesOf(links)
      },
      async embedText(at) {
        const textOf = live.current.onEmbedText
        if (!textOf) throw new Error("There is no vault here to embed it from")
        return textOf(at)
      },
    }
    const requests = flushing.current
    const placings = placing.current
    // Keys the user pressed in the page for the link picker it asked for.
    let keys = createFrameKeys()
    let port: MessagePort | undefined
    let confirmed = false
    let over = false
    let loads = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let shown: Window | null | undefined
    /**
     * Begins again when the app itself put the frame elsewhere on its page:
     * browsers then load Rocky's page anew, in a new window. A page that
     * leaves or reloads keeps the window it has.
     */
    const followWindow = () => {
      const now = frame.current?.contentWindow
      if (now === shown) return
      shown = now
      clearTimeout(timer)
      port?.close()
      port = undefined
      confirmed = false
      loads = 0
      forgetPage()
    }
    /** The page that was there is gone, and answers nothing more. */
    const forgetPage = () => {
      pageWrites = newWrites()
      keys.over()
      page.abort()
      page = new AbortController()
      flushable.current = false
      // Those of a page that is opened anew are dropped.
      if (holding.current) live.current.onNoEdits?.()
      holding.current = false
      for (const request of requests.values()) request.settle()
      takesThings.current = false
      for (const settle of placings.values())
        settle("The drawing was opened again meanwhile. Try again.")
      recovered()
    }
    const disconnect = () => {
      over = true
      clearTimeout(timer)
      port?.close()
      sendToPage.current = undefined
      window.removeEventListener("message", onMessage)
    }
    /** Another page is in the frame: nothing is heard from it, and it goes. */
    const cutOff = () => {
      if (over) return
      disconnect()
      forgetPage()
      setClosedPage(pageKey)
    }
    onFrameLoad.current = () => {
      followWindow()
      if (++loads > 1) return cutOff()
      if (pageScripts.current.length === 0) setLoadedPage(pageKey)
      // A page that left before it had loaded gives the frame one load only,
      // and it is another page's.
      if (!confirmed) timer = setTimeout(cutOff, FRAME_LOADED_TIMEOUT_MS)
    }
    const reply = (message: unknown) => port?.postMessage(message)
    // A press in the frame gives the app no focus event of its own, so its
    // panel does not know it is the one in use, where a link opens.
    const pressed = () =>
      frame.current?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
    /** What the page Rocky built says through its port. */
    const onPortMessage = ({ data }: MessageEvent) => {
      if (over) return
      if (data?.rocky === FRAME_PROTOCOL && data.event === "loaded") {
        confirmed = true
        clearTimeout(timer)
        // Not before: where frames share the app's thread, a script that takes
        // long to start would keep the app from hearing that this is the page.
        if (pageScripts.current.length > 0) {
          const scripts = pageScripts.current
          reply({ rocky: FRAME_PROTOCOL, event: "scripts", scripts })
        }
        return
      }
      if (data?.rocky === FRAME_PROTOCOL && data.event === "started") {
        setLoadedPage(pageKey)
        return
      }
      if (data?.rocky === FRAME_PROTOCOL && data.event === "asking") {
        // An earlier picker keeps its own: it may only be closing now.
        keys = createFrameKeys()
        keys.asked()
        return
      }
      if (data?.rocky === FRAME_PROTOCOL && data.event === "key") {
        if (typeof data.key === "string") keys.heard(data.key)
        return
      }
      if (data?.rocky === FRAME_PROTOCOL && data.event === "asked") {
        keys.sent()
        return
      }
      if (data?.rocky === FRAME_PROTOCOL && data.event === "shortcut") {
        if (!frame.current || !live.current.shortcuts.keys.includes(data.key))
          return
        // The command is for the panel that is in use by then.
        flushSync(pressed)
        pressShortcut(frame.current, data.key, data.repeat === true)
        return
      }
      const request = parseFrameRequest(data)
      if (!request) return
      handleFrameCall(request.method, request.params, host).then(
        (result) => reply({ rocky: FRAME_PROTOCOL, id: request.id, result }),
        (cause: unknown) =>
          reply({
            rocky: FRAME_PROTOCOL,
            id: request.id,
            error: {
              code: cause instanceof FrameCallError ? cause.code : "failed",
              message: cause instanceof Error ? cause.message : String(cause),
            },
          }),
      )
    }
    const onMessage = (event: MessageEvent) => {
      // Only the plugin's own frame is heard: the sandboxed frame's origin is
      // opaque, so the window it came from is the one thing to check.
      if (!frame.current || event.source !== frame.current.contentWindow) {
        return
      }
      followWindow()
      const data: unknown = event.data
      const announced =
        typeof data === "object" &&
        data !== null &&
        (data as { rocky?: unknown }).rocky === FRAME_PROTOCOL
          ? (data as Record<string, unknown>)
          : undefined
      if (announced?.event === "ready") {
        // The bridge says it once, ahead of every script of the plugin's.
        if (port) return cutOff()
        port = event.ports[0]
        if (!port) return
        port.addEventListener("message", onPortMessage)
        port.start()
        sendToPage.current = reply
        reply({
          rocky: FRAME_PROTOCOL,
          event: "init",
          context: live.current.context,
          view: live.current.view?.current,
          theme: live.current.theme,
          linkColors: linkColors(frame.current),
        })
        const own = live.current.shortcuts
        if (own.keys.length > 0 || own.link !== PAGE_LINK_KEY)
          reply({ rocky: FRAME_PROTOCOL, event: "shortcuts", ...own })
        if (live.current.place)
          reply({
            rocky: FRAME_PROTOCOL,
            event: "place",
            place: live.current.place.place,
          })
        return
      }
      if (announced?.event === FLUSHABLE_EVENT) {
        flushable.current = true
        return
      }
      if (announced?.event === FLUSHED_EVENT) {
        if (typeof announced.requestId !== "string") return
        const request = flushing.current.get(announced.requestId)
        if (!request) return
        request.settle(readSaveError(announced))
        if (announced.error === undefined) recovered()
        return
      }
      if (announced?.event === SAVES_EVENT) {
        holding.current = announced.unsaved === true
        if (holding.current && announced.edited !== false)
          live.current.onEdit?.()
        const error = readSaveError(announced)
        if (error === undefined) recovered()
        else failed(error)
        if (!holding.current && !failing.current) live.current.onNoEdits?.()
        return
      }
      if (announced?.event === VIEW_EVENT) {
        const { view: keeps } = live.current
        if (keeps && typeof announced.view === "string")
          keeps.current = announced.view
        return
      }
      if (announced?.event === LINK_EVENT) {
        const link = readFrameLink(announced, frame.current)
        const open = live.current.onOpenLink
        if (!link || !open) return
        pressed()
        open(link)
        return
      }
      if (announced?.event === PROPERTIES_EVENT) {
        const open = live.current.onOpenProperties
        if (!open) return
        pressed()
        open()
        return
      }
      if (announced?.event === FORMULA_READY_EVENT) {
        takesThings.current = true
        return
      }
      if (announced?.event === FILES_READY_EVENT) {
        takesThings.current = true
        if (live.current.onPickPicture)
          frame.current?.contentWindow?.postMessage(
            { rocky: FRAME_PROTOCOL, event: FILES_VAULT_EVENT },
            "*",
          )
        live.current.onFilesReady?.()
        return
      }
      if (announced?.event === PICTURE_PICK_EVENT) {
        const pick = live.current.onPickPicture
        if (!pick) return
        pressed()
        pick()
        return
      }
      if (announced?.event === FORMULA_OPEN_EVENT) {
        const open = live.current.onOpenFormula
        if (!open) return
        const { element, source } = announced
        pressed()
        open({
          source: typeof source === "string" ? source : "",
          ...(typeof element === "string" ? { element } : {}),
        })
        return
      }
      if (
        announced?.event === FORMULA_PLACED_EVENT ||
        announced?.event === FILES_PLACED_EVENT
      )
        placing.current.get(String(announced.requestId))?.(
          readSaveError(announced),
        )
    }
    window.addEventListener("message", onMessage)
    return () => {
      disconnect()
      // The next page announces itself again, if it saves on request.
      forgetPage()
    }
  }, [permissionsKey, pageKey, recovered, failed])

  // The page is told when the colours change.
  useEffect(() => {
    if (!frame.current) return
    sendToPage.current?.({
      rocky: FRAME_PROTOCOL,
      event: "theme",
      theme,
      linkColors: linkColors(frame.current),
    })
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [theme, styleKey])

  // One that is not ready yet is told as it is.
  useEffect(() => {
    sendToPage.current?.({
      rocky: FRAME_PROTOCOL,
      event: "shortcuts",
      ...shortcuts,
    })
  }, [shortcuts])

  useEffect(() => {
    sendToPage.current?.({ rocky: FRAME_PROTOCOL, event: "vault" })
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [vaultRevision])

  // One that is not ready yet is told as it is.
  useEffect(() => {
    if (place)
      sendToPage.current?.({
        rocky: FRAME_PROTOCOL,
        event: "place",
        place: place.place,
      })
  }, [place])

  /**
   * Drops what the page has yet to hand over: it opens anew, from the file. The
   * new page has nothing to save, so its tab can close.
   */
  const discard = () => setAttempt((count) => count + 1)

  const page = built?.key === pageKey ? built : undefined
  if (page && page.html === undefined) {
    return (
      <TabError
        title={`${plugin.name} could not be shown`}
        detail={page.error ?? ""}
        onRetry={() => {
          setAttempt((count) => count + 1)
        }}
      />
    )
  }
  if (page && closedPage === pageKey) {
    return (
      <TabError
        title={`${plugin.name} was closed`}
        detail="The plugin tried to replace its own page with another one, which is a way to send your notes to someone else. Rocky removed the page and cut it off from your vault."
        onRetry={() => {
          setAttempt((count) => count + 1)
        }}
      />
    )
  }
  return (
    <div className="bg-background flex size-full flex-col">
      {stalled ? (
        <TabNotice onDiscard={discard}>
          Still being saved. Your edits are still in this tab.
        </TabNotice>
      ) : (
        failure !== undefined && (
          <SaveFailure
            save={{ status: "failed", error: failure }}
            // What comes of it is shown here.
            onRetry={
              onSaveOver
                ? () =>
                    void onSaveOver().then(
                      () => flush.current().catch(() => {}),
                      (cause: unknown) => failed(messageOf(cause)),
                    )
                : () => void flush.current().catch(() => {})
            }
            retry={onSaveOver && "Save over it"}
            onDiscard={discard}
          />
        )
      )}
      <div className="relative min-h-0 flex-1">
        {page && (
          <iframe
            key={pageKey}
            ref={frame}
            title={plugin.name}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={page.html}
            onLoad={() => onFrameLoad.current?.()}
            className="block size-full border-0 bg-transparent"
          />
        )}
        {loadedPage !== pageKey && <TabLoading />}
      </div>
    </div>
  )
}
