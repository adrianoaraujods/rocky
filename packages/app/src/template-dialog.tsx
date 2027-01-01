import type { TreeNode } from "@rocky/client"
import { use, useMemo, useRef } from "react"

import { CommandDialog } from "./command-dialog.tsx"
import { NewFileIcon } from "./new-file-menu.tsx"
import type { NewFileType } from "./new-files.ts"
import { extensionOf, noteName } from "./paths.ts"
import { NEW_FROM_TEMPLATE, type Template, templatesIn } from "./templates.ts"
import { TemplateScriptsContext } from "./template-scripts.tsx"

/** Asks for the template to make a file from, or to insert in a note. */
export function TemplateDialog({
  title = NEW_FROM_TEMPLATE,
  extension,
  tree,
  folder,
  typeOf,
  finalFocus,
  onClose,
  onPick,
}: {
  title?: string
  /** Offers only the notes with this extension, to insert in another. */
  extension?: string
  /** The whole vault's tree; none while it is being read. */
  tree: TreeNode | undefined
  /** The folder the templates are in; "" when the vault has none. */
  folder: string
  typeOf: (template: Template) => NewFileType
  /** Where the focus goes as it closes, unless that is a new file's name. */
  finalFocus: () => HTMLElement | true
  onClose: () => void
  onPick: (template: Template) => void
}) {
  // The name field of a new file takes the focus once a template is picked.
  const picked = useRef(false)
  const { extensions: scripts } = use(TemplateScriptsContext)
  const templates = useMemo(() => {
    const found = tree && templatesIn(tree, folder, scripts)
    if (extension === undefined) return found
    return found?.filter(
      ({ note, name }) => note && extensionOf(name) === extension,
    )
  }, [tree, folder, extension, scripts])
  const makesFile = extension === undefined
  const none = templates?.length === 0
  const kind = extension ? `${extension} templates` : "templates"
  return (
    <CommandDialog
      open
      title={title}
      inputLabel="Template"
      placeholder="Filter templates…"
      entries={templates?.map((template) => ({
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
        none ? `There are no ${kind} in this vault` : "No templates match"
      }
      emptyHint={none ? howToMakeOne(folder, extension) : undefined}
      finalFocus={() => !(picked.current && makesFile) && finalFocus()}
      onOpenChange={(open) => !open && onClose()}
      onPick={({ id }) => {
        const template = templates?.find(({ path }) => path === id)
        if (!template) return
        picked.current = true
        onPick(template)
      }}
    />
  )
}

function howToMakeOne(folder: string, extension?: string): string {
  if (!folder)
    return "Choose a templates folder in the workspace settings, and put a file in it."
  if (extension)
    return `Put a ${extension} note in a folder called “${folder}” to insert it in others. In its text, {{ title }} becomes the title of the note it is inserted in, {{ today }} the date, and {{ cursor }} is where the cursor goes. The workspace settings can name another folder.`
  return `Put a file in a folder called “${folder}” to make new files from it. In its text, {{ title }} becomes the new file's name, {{ today }} the date, and {{ cursor }} is where the cursor goes. The workspace settings can name another folder.`
}
