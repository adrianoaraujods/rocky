import type { TreeNode, WorkspaceSettings } from "@rocky/client"

import {
  CORE_PLUGIN_ID,
  type PluginManifest,
  pluginEnabled,
} from "./plugins.ts"

/** A type of file the user can make in the vault. */
export type NewFileType = {
  /** `<plugin id>/<document type id>`, such as `excalidraw/drawing`. */
  key: string
  pluginId: string
  /** The document type's id. */
  id: string
  /** Its name, such as "Typst note". */
  name: string
  note: boolean
  /** A new file gets the first, unless its name has another one of them. */
  extensions: readonly string[]
  /** What a new file with the first extension holds; any other starts empty. */
  text: string
  icon?: string
}

/** Drawings, which are notes too (ADR-0038). */
export const DRAWING_KEY = "excalidraw/drawing"

/** Typst notes are the core's own, so no plugin contributes them (ADR-0027). */
const TYPST: NewFileType = {
  key: `${CORE_PLUGIN_ID}/typst`,
  pluginId: CORE_PLUGIN_ID,
  id: "typst",
  name: "Typst note",
  note: true,
  extensions: [".typ"],
  text: "",
}

/**
 * What New file offers in a vault with these settings: its note types, the
 * default one first, then the other types its enabled plugins can make.
 */
export function newFileTypes(
  plugins: readonly PluginManifest[],
  settings:
    | Pick<WorkspaceSettings, "enabledPlugins" | "defaultNoteType">
    | undefined,
): NewFileType[] {
  const contributed = plugins
    .filter((plugin) => pluginEnabled(settings?.enabledPlugins, plugin.id))
    .flatMap((plugin) =>
      plugin.contributes.documentTypes
        .filter((type) => type.note || type.create)
        .map(
          (type): NewFileType => ({
            key: `${plugin.id}/${type.id}`,
            pluginId: plugin.id,
            id: type.id,
            name: type.name,
            note: type.note,
            extensions: type.extensions,
            text: type.create?.text ?? "",
            icon: type.create?.icon,
          }),
        ),
    )
  // A drawing is never the default note type (ADR-0038).
  const rank = (type: NewFileType) =>
    !type.note || type.key === DRAWING_KEY
      ? 2
      : type.id === settings?.defaultNoteType
        ? 0
        : 1
  return [TYPST, ...contributed].toSorted((a, b) => rank(a) - rank(b))
}

function stem(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "")
}

/** "Untitled", or the first "Untitled 2", "Untitled 3"… not in `taken`. */
function free(taken: ReadonlySet<string>, extension = ""): string {
  for (let count = 1; ; count++) {
    const name = count === 1 ? "Untitled" : `Untitled ${count}`
    if (!taken.has(`${name}${extension}`.toLowerCase())) return name
  }
}

/** A name for a note no other note has: they share one name space. */
export function freeNoteName(tree: TreeNode): string {
  const taken = new Set<string>()
  function add(node: TreeNode) {
    if (node.folderNote) taken.add(stem(node.folderNote).toLowerCase())
    if (node.kind === "note") taken.add(stem(node.path).toLowerCase())
    node.children.forEach(add)
  }
  add(tree)
  return free(taken)
}

/** A name, without `extension`, that nothing in `folder` has. */
export function freeFileName(
  folder: TreeNode | undefined,
  extension = "",
): string {
  return free(
    new Set(
      folder?.children.flatMap(({ name, clone }) =>
        clone ? [] : [name.toLowerCase()],
      ),
    ),
    extension,
  )
}

/** The file name for a typed `name`: with an extension of its type. */
export function fileNameOf(type: NewFileType, name: string): string {
  const has = type.extensions.some((extension) =>
    name.toLowerCase().endsWith(extension),
  )
  return has ? name : `${name}${type.extensions[0] ?? ""}`
}

/** The note name for a typed `name`, which may have an extension of its type. */
export function newNoteName(
  type: NewFileType | undefined,
  name: string,
): string {
  const extension = type?.extensions.find((one) =>
    name.toLowerCase().endsWith(one),
  )
  return extension ? name.slice(0, -extension.length) : name
}

/** What a new file called `file` holds. */
export function textOf(type: NewFileType, file: string): string {
  const [extension = ""] = type.extensions
  return file.toLowerCase().endsWith(extension) ? type.text : ""
}

/** "Untitled 2" after "Untitled". */
export function nextFreeName(name: string): string {
  const count = Number(/ (\d+)$/.exec(name)?.[1] ?? 1) + 1
  return `${name.replace(/ \d+$/, "")} ${count}`
}

/** Whether `name` names nothing: blank, or only an extension of `type`. */
export function isBlank(name: string, type?: NewFileType): boolean {
  const text = name.trim().toLowerCase()
  return !text || (type?.extensions.includes(text) ?? false)
}
