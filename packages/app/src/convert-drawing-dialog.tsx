import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"

import { LinkList } from "./link-list.tsx"
import type { DrawingToConvert } from "./use-drawing-conversion.ts"
import { noteName } from "./use-vault-sidebar.ts"

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/**
 * Tells what converting an Obsidian drawing does, before it is done: the links
 * it updates and all that is not in the new drawing.
 */
export function ConvertDrawingDialog({
  asked,
  cancel,
  convert,
}: {
  /** The drawing the user wants converted, if any. */
  asked: DrawingToConvert | undefined
  cancel: () => void
  convert: () => Promise<void>
}) {
  const { plan, converted, problem, running } = asked ?? {}
  return (
    <AppDialog
      open={asked !== undefined}
      // Once it runs, it is done or undone before anything else.
      onOpenChange={(open) => !open && !running && cancel()}
      title="Convert to .excalidraw?"
    >
      {asked && !plan && !problem && <output>Reading the drawing…</output>}
      {plan && converted && (
        <>
          <p className="wrap-anywhere">
            {`This makes ${fileName(plan.path)}, which can be edited here, and moves ${fileName(asked?.path ?? "")} to the trash.`}
          </p>
          {plan.rewrites.length > 0 && (
            <>
              <p>These links are updated:</p>
              <LinkList>
                {plan.rewrites.map(
                  ({ note, oldTarget, newTarget }) =>
                    `${noteName(note)}: ${oldTarget} → ${newTarget}`,
                )}
              </LinkList>
            </>
          )}
          {plan.parts.length > 0 && (
            <>
              <p>
                These links are to a part of the drawing, which Rocky can’t
                show. They open the whole drawing:
              </p>
              <LinkList>
                {plan.parts.map(
                  ({ note, target }) => `${noteName(note)}: ${target}`,
                )}
              </LinkList>
            </>
          )}
          {converted.pictures.length > 0 && (
            <>
              <p>These images can’t be shown, and are left empty:</p>
              <LinkList>{converted.pictures}</LinkList>
            </>
          )}
          {converted.copies.length > 0 && (
            <>
              <p>
                These images stay as they are now when their file changes, as
                its path has a “#”:
              </p>
              <LinkList>{converted.copies}</LinkList>
            </>
          )}
          {converted.text && (
            <>
              <p>
                This text of the note is not in the new drawing. It stays only
                in the trash:
              </p>
              <pre
                aria-label="Text that is not in the new drawing"
                className="bg-muted max-h-40 shrink-0 overflow-y-auto rounded-md p-2 font-sans whitespace-pre-wrap wrap-anywhere select-text"
              >
                {converted.text}
              </pre>
            </>
          )}
        </>
      )}
      {problem && (
        <p role="alert" className="text-destructive wrap-anywhere">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={running} onClick={cancel}>
          Cancel
        </Button>
        <Button disabled={!plan || running} onClick={() => void convert()}>
          {running ? "Converting…" : "Convert"}
        </Button>
      </div>
    </AppDialog>
  )
}
