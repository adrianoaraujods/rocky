import type { NoteProperties, Property, PropertyValue } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { XIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

import {
  PropertiesPanel,
  type PropertiesPanelHandle,
} from "./properties-panel.tsx"
import { type PropertyMove, withMoves } from "./property-moves.ts"
import {
  type PropertyLinksOptions,
  useFollowedAfter,
  usePropertyLinks,
} from "./property-links.ts"
import { messageOf } from "./tab-state.tsx"

/** The properties of a drawing, where its page is open. */
export type DrawingProperties = {
  /** Those in the file, with the changes that are not in it yet. */
  read: () => Promise<NoteProperties>
  /** Saves the new value of a property, along with what could not be saved. */
  change: (key: string, value: PropertyValue | undefined) => Promise<void>
  /** Moves a property, along with what could not be saved. */
  move: (move: PropertyMove) => Promise<void>
  /** Takes what enters the text typed in a field, while there is any. */
  typed: (enter: (() => void) | undefined) => void
  /** Whether a change is not in the file yet. */
  unsaved: () => boolean
  /**
   * Waits for the changes under way. Whether the panel can go: not when one
   * could not be saved meanwhile. One already shown as failed is given up.
   */
  leave: () => Promise<boolean>
}

/**
 * The properties of a drawing in the panel notes have, over the drawing: one
 * can draw on while it is open. Each edit is saved at once.
 */
export function DrawingPropertiesPanel({
  properties: { read, change, move, typed, unsaved, leave },
  revision,
  links: linksOptions,
  adding,
  onAdding,
  onClose,
}: {
  properties: DrawingProperties
  /** Changes when the file may have changed. */
  revision: number
  /** The drawing, and what follows and makes the links in its properties. */
  links: PropertyLinksOptions
  /** The user is to be taken to the empty property, and then `onAdding`. */
  adding: boolean
  onAdding: () => void
  onClose: () => void
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const [shown, setShown] = useState<NoteProperties>()
  const [readError, setReadError] = useState<string>()
  const [writeError, setWriteError] = useState<string>()
  // The newest read or edit: an older answer would undo what it shows.
  const latest = useRef(0)
  const { links, track } = useFollowedAfter(usePropertyLinks(linksOptions))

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
  const close = useCallback(() => {
    void leave().then((left) => left && onClose())
  }, [leave, onClose])

  useEffect(() => panel.current?.focus(), [])
  const list = useRef<PropertiesPanelHandle>(null)
  useEffect(() => {
    if (!adding || !shown) return
    list.current?.add()
    onAdding()
  }, [adding, shown, onAdding])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      // A field with something to undo has taken it.
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented)
        return
      if (!panel.current?.contains(event.target as Node)) return
      event.preventDefault()
      close()
    }
    // After the fields, whose handlers React has further out than the panel.
    window.addEventListener("keydown", escape)
    return () => window.removeEventListener("keydown", escape)
  }, [close])

  /** Shows the properties as they are `after` an edit, which `make` saves. */
  function write(after: Property[], make: () => Promise<void>) {
    if (!shown) return
    const request = ++latest.current
    // Shown at once; the next edit builds on it.
    setShown({ ...shown, properties: after })
    const writing = make()
    writing.then(
      () => {
        if (request !== latest.current) return
        refresh()
      },
      (cause: unknown) => {
        setWriteError(messageOf(cause))
        refresh()
      },
    )
    // After what the write does above.
    track(writing)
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
            onClick={close}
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
              ref={list}
              read={shown}
              readOnly={false}
              source={false}
              writeError={writeError}
              links={links}
              onChange={(after, key) => {
                const edited = after.find((property) => property.key === key)
                write(after, () => change(key, edited?.value))
              }}
              onMove={(key, before) =>
                write(withMoves(shown.properties, [{ key, before }]), () =>
                  move({ key, before }),
                )
              }
              onTyped={typed}
            />
          )}
        </div>
      </dialog>
    </div>
  )
}
