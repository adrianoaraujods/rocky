import type { NoteProperties, Property } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { XIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

import { PropertiesPanel } from "./properties-panel.tsx"
import { messageOf } from "./tab-state.tsx"

/** The properties of a drawing, where its page is open. */
export type DrawingProperties = {
  read: () => Promise<NoteProperties>
  /** Makes the change from the properties `before` to `after` in the file. */
  change: (
    before: readonly Property[],
    after: readonly Property[],
  ) => Promise<void>
  /** Whether an edit is not in the file yet. */
  unsaved: () => boolean
}

/**
 * The properties of a drawing in the panel notes have, over the drawing: one
 * can draw on while it is open. Each edit is saved at once.
 */
export function DrawingPropertiesPanel({
  properties: { read, change, unsaved },
  revision,
  onClose,
}: {
  properties: DrawingProperties
  /** Changes when the file may have changed. */
  revision: number
  onClose: () => void
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const [shown, setShown] = useState<NoteProperties>()
  const [readError, setReadError] = useState<string>()
  const [writeError, setWriteError] = useState<string>()
  // The newest read or edit: an older answer would undo what it shows.
  const latest = useRef(0)

  const refresh = useCallback(() => {
    const request = ++latest.current
    read().then(
      (now) => {
        if (request !== latest.current) return
        setShown(now)
        setReadError(undefined)
        // What failed may have been saved since, as the tab was.
        if (!unsaved()) setWriteError(undefined)
      },
      (cause: unknown) => {
        if (request === latest.current) setReadError(messageOf(cause))
      },
    )
  }, [read, unsaved])

  useEffect(refresh, [refresh, revision])
  useEffect(() => panel.current?.focus(), [])
  useEffect(() => {
    const leave = (event: KeyboardEvent) => {
      // A field with something to undo has taken it.
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented)
        return
      if (!panel.current?.contains(event.target as Node)) return
      event.preventDefault()
      onClose()
    }
    // After the fields, whose handlers React has further out than the panel.
    window.addEventListener("keydown", leave)
    return () => window.removeEventListener("keydown", leave)
  }, [onClose])

  function write(after: Property[]) {
    if (!shown) return
    const request = ++latest.current
    // Shown at once; the next edit builds on it.
    setShown({ ...shown, properties: after })
    change(shown.properties, after).then(
      () => {
        if (request !== latest.current) return
        refresh()
      },
      (cause: unknown) => {
        setWriteError(messageOf(cause))
        refresh()
      },
    )
  }

  return (
    // The drawing around the panel can still be drawn in.
    <div className="pointer-events-none absolute inset-x-4 top-16 bottom-4 flex items-start">
      <dialog
        ref={panel}
        open
        aria-label="Drawing properties"
        tabIndex={-1}
        className="bg-popover text-popover-foreground pointer-events-auto static m-0 flex max-h-full w-88 max-w-full flex-col rounded-lg border p-0 shadow-md outline-none"
      >
        <div className="flex items-center justify-between py-1 pr-1 pl-4">
          <h2 className="text-sm font-medium">Properties</h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close properties"
            title="Close properties"
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
        <div className="min-h-0 overflow-y-auto px-4">
          {readError !== undefined && (
            <p
              role="alert"
              className="text-destructive pb-3 text-sm break-words"
            >
              The properties could not be read: {readError}
            </p>
          )}
          {shown && (
            <PropertiesPanel
              read={shown}
              readOnly={false}
              source={false}
              writeError={writeError}
              onChange={write}
            />
          )}
        </div>
      </dialog>
    </div>
  )
}
