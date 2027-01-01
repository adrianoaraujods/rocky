import type { EditorView } from "@codemirror/view"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@rocky/ui/components/context-menu"
import { Fragment, type RefObject, use } from "react"

import { type TableMenuRequest, writingEditor } from "./markdown-table.ts"
import { WritingContext, WritingItems } from "./writing/writing-menu.tsx"

/** The menu of a table's row or column, opened by the table in the note. */
export function TableMenu({
  request,
  view,
  onClose,
}: {
  request: TableMenuRequest | undefined
  view: RefObject<EditorView | null>
  onClose: () => void
}) {
  const writing = use(WritingContext)
  return (
    <ContextMenu
      open={request !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      label={request?.label ?? "Table"}
      anchor={request?.anchor}
      // Back to the cell being written, which an action may have changed.
      finalFocus={() =>
        view.current ? writingEditor(view.current).contentDOM : true
      }
    >
      {request?.groups.map((group, index) => (
        <Fragment key={group[0]?.label}>
          {index > 0 && <ContextMenuSeparator />}
          {group.map((action) => (
            <ContextMenuItem
              key={action.label}
              disabled={action.disabled}
              checked={action.checked}
              shortcut={action.shortcut}
              onClick={action.run}
            >
              {action.label}
            </ContextMenuItem>
          ))}
        </Fragment>
      ))}
      {request?.writing && writing && view.current && (
        <>
          <ContextMenuSeparator />
          <WritingItems writing={writing} view={view.current} />
        </>
      )}
    </ContextMenu>
  )
}
