import {
  type Client,
  ClientError,
  FileChangedError,
  type LinkRewrite,
  type TreeNode,
  type VaultDelta,
} from "@rocky/client"
import { act } from "@testing-library/react"

import { settingsOf } from "./vault-writes.ts"

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

const isNote = (path: string) => /\.(typ|md|excalidraw)$/.test(path)
export const encode = (text: string) => new TextEncoder().encode(text)
const LINK = /\[\[([^\]]+)\]\]|#link\("([^"]+)"\)/g

function mapped(path: string, from: string, to: string): string {
  if (path === from) return to
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : path
}

export const SETTINGS = ".rocky.json"

/** The settings of a folder that shows `clones` too. */
export const showing = (...clones: string[]) =>
  `{ "items": ${JSON.stringify(clones.map((path) => `/${path}`))} }\n`

/** What the settings `text` of a folder show that is elsewhere. */
const clonesIn = (text: string | undefined): string[] =>
  text === undefined
    ? []
    : (JSON.parse(text) as { items: string[] }).items.map((path) =>
        path.slice(1),
      )

const stem = (path: string) => path.replace(/\.(typ|md)$/, "")

/** A third-party plugin, allowed in a vault with a `Plan.board`. */
const BOARDS = JSON.stringify({
  id: "boards",
  name: "Boards",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "sandboxed-ui",
  entry: "index.html",
  permissions: ["vault:read", "vault:write"],
  contributes: {
    documentTypes: [
      {
        id: "board",
        name: "Board",
        extensions: [".board"],
        note: false,
        view: "frame",
      },
    ],
  },
})

/** The properties at the top of a note, in Typst notes too to keep it short. */
const HEADER = /^---\n((?:\w+: .*\n)*)---\n/

/** A vault in memory that renames, moves and updates links as the core does. */
export function memoryVault(files: Record<string, string>) {
  const watchers = new Set<(delta: VaultDelta) => void>()
  const connections = new Set<(connected: boolean) => void>()
  // A server that is away answers nothing.
  let reachable = true
  const failing = new Set<string>()
  /** Runs before the call of that name does its work. */
  const before: Partial<Record<keyof Client, () => void | Promise<void>>> = {}
  let layout: string | null = null
  let enabledPlugins = [
    "image",
    "code",
    "markdown",
    "excalidraw",
    "boards",
    "board",
  ]
  let allowThirdPartyPlugins = "Plan.board" in files

  const renamedTo = (path: string, name: string) => {
    const folder = path.slice(0, path.lastIndexOf("/") + 1)
    const extension = path in files ? path.slice(path.lastIndexOf(".")) : ""
    return `${folder}${name.endsWith(extension) ? name : name + extension}`
  }
  const plan = (from: string, to: string): LinkRewrite[] =>
    Object.entries(files).flatMap(([path, text]) =>
      !isNote(path)
        ? []
        : [...text.matchAll(LINK)].flatMap((link) => {
            const target = link[1] ?? link[2]
            const next = mapped(target, stem(from), stem(to))
            if (next === target) return []
            const at = link.index + link[0].indexOf(target)
            return {
              note: mapped(path, from, to),
              from: at,
              to: at + target.length,
              oldTarget: target,
              newTarget: next,
            }
          }),
    )
  /** Has the settings of the folders name what is at `from` at `to`. */
  const followClones = (from: string, to?: string) => {
    for (const path of Object.keys(files)) {
      if (path.split("/").at(-1) !== SETTINGS) continue
      const clones = clonesIn(files[path])
      const next = clones.flatMap((clone) =>
        mapped(clone, from, "") === clone
          ? [clone]
          : to === undefined
            ? []
            : [mapped(clone, from, to)],
      )
      if (next.join() !== clones.join()) files[path] = showing(...next)
    }
  }
  const move = (from: string, to: string) => {
    followClones(from, to)
    for (const path of Object.keys(files)) {
      const next = mapped(path, from, to)
      if (next === path) continue
      files[next] = files[path]
      delete files[path]
    }
    return to
  }
  const write = (path: string, text: string) => {
    if (failing.has(path)) throw new Error("disk full")
    files[path] = text
  }
  const refuseIfChanged = (path: string, base: string | undefined) => {
    if (base !== undefined && path in files && files[path] !== base)
      throw new FileChangedError(files[path])
  }
  const tree = (folder = ""): TreeNode => {
    const prefix = folder && `${folder}/`
    const names = new Set(
      Object.keys(files)
        .filter((path) => path.startsWith(prefix))
        .map((path) => path.slice(prefix.length).split("/")[0]),
    )
    return {
      name: folder.slice(folder.lastIndexOf("/") + 1),
      path: folder,
      kind: "folder",
      children: [
        ...[...names].map((name): TreeNode => {
          const path = prefix + name
          return path in files
            ? {
                name,
                path,
                kind: isNote(path) ? "note" : "file",
                children: [],
              }
            : tree(path)
        }),
        ...clonesIn(files[prefix + SETTINGS]).map(
          (path): TreeNode => ({
            name: path.slice(path.lastIndexOf("/") + 1),
            path,
            kind: "note",
            clone: true,
            cloneParent: folder,
            children: [],
          }),
        ),
      ],
    }
  }

  const client: Client = {
    openVault: async () => {},
    tree: async () => {
      await before.tree?.()
      return tree()
    },
    readNote: async (path) => {
      await before.readNote?.()
      if (!(path in files)) throw new Error(`${path} is not there`)
      return files[path]
    },
    async writeNote(path, text, base) {
      await before.writeNote?.()
      refuseIfChanged(path, base)
      // As the core does, it makes a note that is not there.
      write(path, text)
    },
    readFile: async (path) => (path in files ? encode(files[path]) : null),
    async writeFile(path, text, base) {
      await before.writeFile?.()
      if (!(path in files)) throw new Error(`${path} is not there`)
      refuseIfChanged(path, base)
      write(path, text)
    },
    async writeFileBytes(path, bytes) {
      if (!(path in files)) throw new Error(`${path} is not there`)
      write(path, new TextDecoder().decode(bytes))
    },
    async rename(path, name) {
      await before.rename?.()
      return move(path, renamedTo(path, name))
    },
    moveTo: unused,
    renameRewrites: async (path, name) => plan(path, renamedTo(path, name)),
    moveRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    async applyLinkRewrites(rewrites) {
      await before.applyLinkRewrites?.()
      for (const {
        note,
        from,
        to,
        oldTarget,
        newTarget,
      } of rewrites.toReversed()) {
        const text = files[note]
        if (text.slice(from, to) !== oldTarget)
          throw new Error(`the link moved in ${note}`)
        files[note] = text.slice(0, from) + newTarget + text.slice(to)
      }
    },
    readProperties: async (text) => {
      const header = HEADER.exec(text)
      const lines = header ? header[1].split("\n").filter(Boolean) : []
      return {
        properties: lines.map((line) => {
          const [key, value] = line.split(": ")
          return { key, value }
        }),
        title: null,
        header: header && { from: 0, to: header[0].length },
        error: null,
      }
    },
    async writeProperties(text, properties) {
      await before.writeProperties?.()
      const lines = properties.map(({ key, value }) => `${key}: ${value}\n`)
      return `---\n${lines.join("")}---\n${text.replace(HEADER, "")}`
    },
    recentVaults: async () => [],
    hasSettings: async () => true,
    readSettings: async () => ({
      ignore: [],
      noteNameCollisions: "warn",
      linkTarget: "shortest",
      doubleBracket: false,
      showHiddenFiles: true,
      snippets: [],
      enabledPlugins,
      allowThirdPartyPlugins,
    }),
    writeSettings: async (settings) => {
      allowThirdPartyPlugins = settings.allowThirdPartyPlugins ?? false
      enabledPlugins = settings.enabledPlugins ?? enabledPlugins
    },
    listSnippets: async () => [],
    listPlugins: async () =>
      allowThirdPartyPlugins ? [{ id: "boards", manifest: BOARDS }] : [],
    readPluginFile: async () => "<p>the drawing page</p>",
    readLayout: async () => layout,
    writeLayout: async (text) => {
      layout = text
    },
    trashed: async () => ({ system: false, entries: [] }),
    restore: unused,
    createNote: unused,
    createFile: unused,
    async copyFile(path) {
      const copy = path.replace(/\.[^.]*$/, " 1$&")
      files[copy] = files[path]
      return copy
    },
    createFromTemplate: unused,
    insertTemplate: unused,
    createFolder: unused,
    async createChildNote(path, name) {
      const parent = `${stem(path)}/${path}`
      const rewrites = plan(path, parent)
      move(path, parent)
      const child = `${stem(path)}/${name}.typ`
      files[child] = ""
      return { path: child, parent, rewrites }
    },
    listProperties: async () => [],
    propertyTypes: async () => [],
    setPropertyType: async () => {},
    setPropertyHidden: async () => {},
    readDictionary: async () => [],
    addWord: async () => {},
    removeWord: async () => {},
    newNoteTemplate: async () => null,
    folderSettings: async () => ({
      settings: { templates: {} },
      inherited: {},
      items: [],
    }),
    async changeFolderSettings(folder, { title }) {
      await before.changeFolderSettings?.()
      const path = settingsOf(folder)
      const settings = JSON.parse(files[path] ?? "{}") as object
      write(path, `${JSON.stringify({ ...settings, title })}\n`)
    },
    listNotes: async () =>
      Object.keys(files)
        .filter(isNote)
        .map((path) => ({ path, title: null, aliases: [] })),
    async trash(path) {
      await before.trash?.()
      followClones(path)
      for (const at of Object.keys(files))
        if (mapped(at, path, "") !== at) delete files[at]
    },
    async addClone(path, place) {
      await before.addClone?.()
      const settings = settingsOf(place)
      write(settings, showing(...clonesIn(files[settings]), path))
      return { path, parent: place, rewrites: [] }
    },
    async removeClone(path, parent) {
      await before.removeClone?.()
      const settings = `${parent}/${SETTINGS}`
      const kept = clonesIn(files[settings]).filter((one) => one !== path)
      write(settings, showing(...kept))
    },
    resolveLink: async () => ({ status: "missing", heading: null }),
    linkTarget: unused,
    noteHeadings: async () => [],
    search: unused,
    pendingText: async () => [],
    contentHash: async () => "hash",
    setText: async () => undefined,
    clearText: async () => undefined,
    backlinks: async () => [],
    sheetBacklinks: async () => [],
    unreadLinks: async () => [],
    unreadable: async () => [],
    usedBy: async () => [],
    dependents: async () => [],
    watchVault(onDelta) {
      watchers.add(onDelta)
      return () => watchers.delete(onDelta)
    },
    watchConnection(onChange) {
      connections.add(onChange)
      return () => connections.delete(onChange)
    },
    dispose() {},
  }
  // Calls run in the order they are made, as in every transport.
  let queue: Promise<unknown> = Promise.resolve()
  for (const [name, call] of Object.entries(client)) {
    if (name.startsWith("watch") || name === "dispose") continue
    const run = call as (...args: unknown[]) => Promise<unknown>
    Object.assign(client, {
      [name]: (...args: unknown[]) => {
        const result = queue.then(() => {
          if (!reachable) throw new ClientError("Unreachable", "no answer")
          return run(...args)
        })
        queue = result.catch(() => {})
        return result
      },
    })
  }
  return {
    client,
    files,
    before,
    failing,
    layout: () => layout,
    watched: () => watchers.size > 0,
    async connection(connected: boolean) {
      reachable = connected
      await act(async () => {
        for (const watch of connections) watch(connected)
        if (!connected) return
        for (const watch of watchers)
          watch({ added: [], removed: [], changed: [""] })
      })
    },
    /** Another program writes `text` at `path`, and the watcher sees it. */
    async changedOutside(path: string, text: string) {
      files[path] = text
      await act(async () => {
        for (const watch of watchers)
          watch({ added: [], removed: [], changed: [path] })
      })
    },
  }
}
