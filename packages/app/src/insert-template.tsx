import { isolateHistory } from "@codemirror/commands"
import type { EditorView } from "@codemirror/view"
import type { Client, TreeNode, WorkspaceSettings } from "@rocky/client"
import { type ReactNode, useRef, useState } from "react"

import { leaveCell } from "./markdown-table.ts"
import { extensionOf, stemOf } from "./paths.ts"
import type { PluginManifest } from "./plugins.ts"
import { ScriptCancelled, type TemplateScripts } from "./template-scripts.tsx"
import { TemplateDialog } from "./template-dialog.tsx"
import {
  INSERT_TEMPLATE,
  type Template,
  templatesFolder,
  typeOfTemplate,
} from "./templates.ts"
import { parentFolder } from "./tree-rows.ts"

/** What is asked for: a template for the note at `path`, in `view`. */
type Request = {
  client: Client
  view: EditorView
  path: string
  /** The vault's tree, once read. */
  tree?: TreeNode
}

/** Has the user choose a template, and puts it in the note being edited. */
export function useInsertTemplate({
  client,
  plugins,
  settings,
  saveFile,
  scripts,
  setNotice,
}: {
  client: Client | undefined
  plugins: readonly PluginManifest[]
  settings: WorkspaceSettings | undefined
  /** Saves the edits to the file at a path; fails when it cannot. */
  saveFile: (path: string) => Promise<void>
  scripts: TemplateScripts
  setNotice: (notice: string | undefined) => void
}): {
  insertTemplate: (view: EditorView, path: string) => void
  templateDialog: ReactNode
} {
  const [request, setRequest] = useState<Request>()
  // The one the dialog is open for: its tree may come after it closed.
  const open = useRef<Request>(undefined)

  function close() {
    open.current = undefined
    setRequest(undefined)
  }

  function insertTemplate(view: EditorView, path: string) {
    if (!client) return
    if (view.state.readOnly) {
      setNotice("A template can't be inserted while the note is only read.")
      return
    }
    setNotice(undefined)
    leaveCell(view)
    const asked: Request = { client, view, path }
    open.current = asked
    setRequest(asked)
    client.tree().then(
      (tree) => {
        if (open.current === asked) setRequest({ ...asked, tree })
      },
      (cause: unknown) => {
        if (open.current !== asked) return
        close()
        setNotice(`The templates could not be read: ${String(cause)}`)
      },
    )
  }

  async function insert({ client: from, view, path }: Request, of: Template) {
    try {
      await saveFile(of.path)
      const title = stemOf(nameIn(path))
      const file = { title, folder: parentFolder(path), path }
      const { now, values } = await scripts.valuesFor(of.path, file)
      await putIn(view, title, (note) =>
        from.insertTemplate(of.path, note, now, values),
      )
    } catch (cause) {
      if (cause instanceof ScriptCancelled) return
      setNotice(`The template was not inserted: ${String(cause)}`)
    }
  }

  return {
    insertTemplate,
    templateDialog: request && (
      <TemplateDialog
        title={INSERT_TEMPLATE}
        extension={extensionOf(request.path)}
        tree={request.tree}
        folder={templatesFolder(settings)}
        typeOf={(template) => typeOfTemplate(template, plugins, settings)}
        finalFocus={() => request.view.contentDOM}
        onClose={close}
        onPick={(template) => {
          close()
          void insert(request, template)
        }}
      />
    ),
  }
}

const nameIn = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/**
 * Makes the changes that `ask` gives for the note in `view`, as one step to
 * undo. What was typed or selected meanwhile has it asked again.
 */
async function putIn(
  view: EditorView,
  name: string,
  ask: (
    note: Parameters<Client["insertTemplate"]>[1],
  ) => ReturnType<Client["insertTemplate"]>,
) {
  for (;;) {
    const { doc, selection } = view.state
    const { from, to } = selection.main
    const { changes, cursor } = await ask({
      name,
      text: doc.toString(),
      from,
      to,
    })
    if (!view.dom.isConnected) throw new Error("the note was closed")
    if (view.state.readOnly) throw new Error("the note is only read now")
    const { state } = view
    if (!state.doc.eq(doc) || !state.selection.eq(selection)) continue
    view.dispatch({
      changes,
      selection: { anchor: cursor },
      scrollIntoView: true,
      // Lets it write in the properties while the panel stands for them.
      userEvent: "input.properties",
      annotations: isolateHistory.of("full"),
    })
    return
  }
}
