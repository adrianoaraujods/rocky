import { Button } from "@rocky/ui/components/button"
import { AppDialog, type AppDialogProps } from "@rocky/ui/components/dialog"
import { Input } from "@rocky/ui/components/input"
import { type FormEvent, useId, useRef, useState } from "react"

import { messageOf } from "./tab-state.tsx"

export type RenameDialogProps = {
  /** The name shown for what is renamed. */
  name: string
  /** The name there is to change. */
  initial: string
  /** Where the focus goes as it closes. */
  finalFocus?: AppDialogProps["finalFocus"]
  onClose: () => void
  /** Renames it; a rejection is shown at the field. */
  onSubmit: (name: string) => Promise<void>
}

/** Asks for a new name where the file tree, which has a field for it, is not. */
export function RenameDialog({
  name: shown,
  initial,
  finalFocus,
  onClose,
  onSubmit,
}: RenameDialogProps) {
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(initial)
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const problemId = useId()

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (name === initial) return onClose()
    setBusy(true)
    try {
      await onSubmit(name)
      onClose()
    } catch (cause) {
      setProblem(messageOf(cause))
      setBusy(false)
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={(open) => {
        // Under way, it can still be refused, which is told here.
        if (!open && !busy) onClose()
      }}
      title={`Rename ${shown}`}
      initialFocus={input}
      finalFocus={finalFocus}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => void submit(event)}
      >
        <Input
          ref={input}
          aria-label={`New name for ${shown}`}
          aria-invalid={problem !== undefined}
          aria-describedby={problem ? problemId : undefined}
          autoComplete="off"
          spellCheck={false}
          value={name}
          readOnly={busy}
          onChange={(event) => {
            setName(event.target.value)
            setProblem(undefined)
          }}
          onFocus={(event) => event.target.select()}
        />
        {problem && (
          <p
            id={problemId}
            role="alert"
            className="text-destructive text-sm break-words"
          >
            {problem}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            Rename
          </Button>
        </div>
      </form>
    </AppDialog>
  )
}
