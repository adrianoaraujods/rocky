import type { FormulaPicture } from "@rocky/excalidraw-frame/formula"
import { AppDialog } from "@rocky/ui/components/dialog"
import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import { renderToString } from "katex"
import { useEffect, useId, useRef, useState } from "react"

import { formulaPicture } from "./formula-picture.ts"
import { LATEX_LIMITS } from "./latex-limits.ts"
import { messageOf } from "./tab-state.tsx"

/** LaTeX as KaTeX draws it, or what is wrong and the `last` that was right. */
function draw(source: string, last = ""): { html: string; invalid?: string } {
  try {
    const options = { ...LATEX_LIMITS, displayMode: true, throwOnError: true }
    return { html: renderToString(source, options) }
  } catch (cause) {
    const invalid = messageOf(cause).replace(/^KaTeX parse error: /, "")
    return { html: last, invalid }
  }
}

/** The box to write a drawing's formula in, as LaTeX, with a preview. */
export function FormulaBox({
  source: before,
  editing,
  onPlace,
  onClose,
  focusAfter,
}: {
  /** What the formula is now; empty for a new one. */
  source: string
  /** Whether it is in the drawing already. */
  editing: boolean
  /** Puts the formula in the drawing. The box stays, with why, if it fails. */
  onPlace: (picture: FormulaPicture) => Promise<void>
  onClose: () => void
  /** What takes the focus once the box is gone. */
  focusAfter: () => HTMLElement | boolean
}) {
  const [source, setSource] = useState(before)
  const [{ html, invalid }, setDrawn] = useState(() => draw(before))
  const [failure, setFailure] = useState<string>()
  const [placing, setPlacing] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const closed = useRef(false)
  const errorId = useId()

  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])

  const ready = source.trim() !== "" && invalid === undefined && !placing

  async function place() {
    if (!ready) return
    if (editing && source === before) return onClose()
    setPlacing(true)
    setFailure(undefined)
    try {
      const picture = await formulaPicture(source, document)
      if (closed.current) return
      await onPlace(picture)
    } catch (cause) {
      setFailure(messageOf(cause))
      setPlacing(false)
      return
    }
    if (!closed.current) onClose()
  }

  const error = invalid ?? failure
  return (
    <AppDialog
      open
      title={editing ? "Edit formula" : "Insert formula"}
      placement="top"
      className="max-w-lg"
      // At once, not in the next frame: keys pressed before would be lost.
      initialFocus={() => {
        if (!field.current) return true
        field.current.focus()
        return false
      }}
      finalFocus={focusAfter}
      onOpenChange={(open) => !open && onClose()}
    >
      <textarea
        ref={field}
        aria-label="LaTeX"
        aria-invalid={invalid !== undefined}
        aria-describedby={errorId}
        rows={3}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder="\frac{a}{b}"
        value={source}
        readOnly={placing}
        className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 placeholder:text-muted-foreground w-full shrink-0 resize-y rounded-md border px-2 py-1.5 font-mono text-sm outline-none focus-visible:ring-3"
        onChange={(event) => {
          const { value } = event.target
          setSource(value)
          setDrawn((last) => draw(value, last.html))
          setFailure(undefined)
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return
          if (event.nativeEvent.isComposing) return
          event.preventDefault()
          void place()
        }}
      />
      <section
        aria-label="Preview"
        className={cn(
          "bg-background min-h-20 shrink-0 overflow-x-auto rounded-md border px-3 text-lg",
          invalid !== undefined && "opacity-50",
        )}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <output
        id={errorId}
        className="text-destructive block min-h-5 text-sm break-words"
      >
        {error}
      </output>
      <div className="flex shrink-0 justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={!ready}
          title="Ctrl+Enter"
          onClick={() => void place()}
        >
          {editing ? "Save" : "Insert"}
        </Button>
      </div>
    </AppDialog>
  )
}
