import type { TreeNode, WorkspaceSettings } from "@rocky/client"

import { isHidden } from "./hidden-files.ts"
import { type NewFileType, newFileTypes } from "./new-files.ts"
import { extensionOf } from "./paths.ts"
import { type PluginManifest, pluginEnabled } from "./plugins.ts"
import { scriptsAmong } from "./script-files.ts"

/** The built-in plugin that templates are (ADR-0029). */
export const TEMPLATES_PLUGIN_ID = "templates"

/** What the command, the menu items and the dialog are called. */
export const NEW_FROM_TEMPLATE = "New from template…"

/** The same, of the command that puts one in the open note. */
export const INSERT_TEMPLATE = "Insert template…"

/** Whether files can be made from templates in a vault with these settings. */
export function offersTemplates(
  plugins: readonly PluginManifest[],
  settings: Pick<WorkspaceSettings, "enabledPlugins"> | undefined,
): boolean {
  return (
    plugins.some((plugin) => plugin.id === TEMPLATES_PLUGIN_ID) &&
    pluginEnabled(settings?.enabledPlugins, TEMPLATES_PLUGIN_ID)
  )
}

/** The folder the templates are in, as the core reads the setting; "" is none. */
export function templatesFolder(
  settings: WorkspaceSettings | undefined,
): string {
  const folder = settings?.["templates.folder"] ?? "Templates"
  return folder.trim().replace(/^\/+|\/+$/g, "")
}

/** A file that new ones can be made from. */
export type Template = {
  path: string
  /** Its file name. */
  name: string
  note: boolean
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/**
 * The files in `folder` of `tree`, and in the folders there, without the
 * scripts, which are known by their extensions.
 */
export function templatesIn(
  tree: TreeNode,
  folder: string,
  scripts?: ReadonlySet<string>,
): Template[] {
  if (!folder) return []
  const found: Template[] = []
  function add(node: TreeNode) {
    if (node.clone) return
    const inside = node.path.startsWith(`${folder}/`)
    const isAround = node.path === "" || folder.startsWith(`${node.path}/`)
    if (!inside && node.path !== folder && !isAround) return
    // The folder itself may be hidden, as `.templates`.
    if (inside && isHidden(node.path.slice(folder.length + 1))) return
    if (node.kind !== "folder") {
      if (inside)
        found.push({
          path: node.path,
          name: node.name,
          note: node.kind === "note",
        })
      return
    }
    if (node.folderNote && !isAround)
      found.push({
        path: node.folderNote,
        name: nameOf(node.folderNote),
        note: true,
      })
    node.children.forEach(add)
  }
  add(tree)
  if (!scripts) return found
  const paths = found.map(({ path }) => path)
  const those = scriptsAmong(paths, scripts)
  return found.filter(({ path }) => !those.has(path))
}

/** The type of the files made from `template`, which keep its extension. */
export function typeOfTemplate(
  template: Template,
  plugins: readonly PluginManifest[],
  settings: WorkspaceSettings | undefined,
): NewFileType {
  const extension = extensionOf(template.name)
  const known = newFileTypes(plugins, settings).find((type) =>
    type.extensions.includes(extension),
  )
  return {
    key: `template ${template.path}`,
    pluginId: known?.pluginId ?? TEMPLATES_PLUGIN_ID,
    id: known?.id ?? "file",
    name: known?.name ?? "File",
    icon: known?.icon,
    note: template.note,
    extensions: extension ? [extension] : [],
    text: "",
  }
}

const two = (number: number) => String(number).padStart(2, "0")

/** `date` in the user's time zone, as the core takes it. */
export function localTime(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0")
  const day = `${year}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
  return `${day}T${time.map(two).join(":")}`
}
