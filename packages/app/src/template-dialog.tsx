import type { TreeNode } from "@rocky/client"
import { useMemo, useRef } from "react"

import { CommandDialog } from "./command-dialog.tsx"
import { NewFileIcon } from "./new-file-menu.tsx"
import type { NewFileType } from "./new-files.ts"
import { noteName } from "./paths.ts"
import { NEW_FROM_TEMPLATE, type Template, templatesIn } from "./templates.ts"

/** Asks for the template to make a file from. */
export function TemplateDialog({
  tree,
  folder,
  typeOf,
  finalFocus,
  onClose,
  onPick,
}: {
  /** The whole vault's tree. */
  tree: TreeNode
  /** The folder the templates are in; "" when the vault has none. */
  folder: string
  typeOf: (template: Template) => NewFileType
  /** Where the focus goes as it closes without a pick. */
  finalFocus: () => HTMLElement | true
  onClose: () => void
  onPick: (template: Template) => void
}) {
  // The name field takes the focus once a template is picked.
  const picked = useRef(false)
  const templates = useMemo(() => templatesIn(tree, folder), [tree, folder])
  return (
    <CommandDialog
      open
      title={NEW_FROM_TEMPLATE}
      inputLabel="Template"
      placeholder="Filter templates…"
      entries={templates.map((template) => ({
        id: template.path,
        label: template.note ? noteName(template.name) : template.name,
        detail: template.path.slice(folder.length + 1),
        icon: (
          <NewFileIcon
            type={typeOf(template)}
            className="text-muted-foreground size-4 shrink-0"
          />
        ),
      }))}
      emptyMessage={
        templates.length > 0
          ? "No templates match"
          : "There are no templates in this vault"
      }
      emptyHint={templates.length > 0 ? undefined : howToMakeOne(folder)}
      finalFocus={() => !picked.current && finalFocus()}
      onOpenChange={(open) => !open && onClose()}
      onPick={({ id }) => {
        const template = templates.find(({ path }) => path === id)
        if (!template) return
        picked.current = true
        onPick(template)
      }}
    />
  )
}

function howToMakeOne(folder: string): string {
  if (!folder)
    return "Choose a templates folder in the workspace settings, and put a file in it."
  return `Put a file in a folder called “${folder}” to make new files from it. In its text, {{ title }} becomes the new file's name and {{ today }} the date. The workspace settings can name another folder.`
}
