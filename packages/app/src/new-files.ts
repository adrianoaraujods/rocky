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
  /** The extension a new file gets, unless it is a note: the core picks one. */
  extension: string
  /** What a new file holds. */
  text: string
  icon?: string
}

/** Typst notes are the core's own, so no plugin contributes them (ADR-0027). */
const TYPST: NewFileType = {
  key: `${CORE_PLUGIN_ID}/typst`,
  pluginId: CORE_PLUGIN_ID,
  id: "typst",
  name: "Typst note",
  note: true,
  extension: ".typ",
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
            extension: type.extensions[0] ?? "",
            text: type.create?.text ?? "",
            icon: type.create?.icon,
          }),
        ),
    )
  const rank = (type: NewFileType) =>
    !type.note ? 2 : type.id === settings?.defaultNoteType ? 0 : 1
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
    new Set(folder?.children.map((node) => node.name.toLowerCase())),
    extension,
  )
}
