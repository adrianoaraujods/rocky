import type { TreeNode } from "@rocky/client"

import { extensionOf, stemOf } from "./paths.ts"
import { parentFolder } from "./tree-rows.ts"

/** The built-in plugin that the scripts of templates are (ADR-0042). */
export const TEMPLATE_SCRIPTS_PLUGIN_ID = "template-scripts"

/**
 * Extensions that are a program's whatever this device can run, so that a
 * template never quietly goes without the values of its script.
 */
const LANGUAGES =
  ".js .mjs .cjs .ts .mts .cts .py .rb .pl .php .lua .r .jl .sh .bash .zsh .fish .ps1 .bat .cmd".split(
    " ",
  )

/** The extensions of scripts, with those this device has a command for. */
export const scriptExtensions = (
  commands: Readonly<Record<string, string>> = {},
): ReadonlySet<string> => new Set([...LANGUAGES, ...Object.keys(commands)])

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)
/** What a template and its script have in common. */
const placeOf = (path: string) =>
  `${parentFolder(path)}/${stemOf(nameOf(path))}`

/** Which of `paths` are scripts: those with a file next to them that they are
 * for. One without is a file as any other, which can be a template itself. */
export function scriptsAmong(
  paths: readonly string[],
  extensions: ReadonlySet<string>,
): Set<string> {
  const isProgram = (path: string) => extensions.has(extensionOf(path))
  const templates = new Set(
    paths.filter((path) => !isProgram(path)).map(placeOf),
  )
  return new Set(
    paths.filter((path) => isProgram(path) && templates.has(placeOf(path))),
  )
}

/** The scripts of the template at `template`, in order. */
export function scriptsOf(
  tree: TreeNode,
  template: string,
  extensions: ReadonlySet<string>,
): string[] {
  const near = [template]
  const folder = parentFolder(template)
  function look(node: TreeNode) {
    if (node.clone) return
    if (node.path === folder) {
      for (const { path, kind, clone } of node.children)
        if (kind === "file" && !clone) near.push(path)
      return
    }
    for (const child of node.children)
      if (
        child.kind === "folder" &&
        (folder === child.path || folder.startsWith(`${child.path}/`))
      )
        look(child)
  }
  look(tree)
  const place = placeOf(template)
  return [...scriptsAmong(near, extensions)]
    .filter((path) => placeOf(path) === place)
    .toSorted()
}
