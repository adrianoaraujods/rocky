import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"
import { useRef } from "react"

/** Asks whether to close `what`, such as the window, although edits would be lost: `reasons`. */
export function CloseWindowDialog({
  reasons,
  what = "Rocky",
  onKeepOpen,
  onClose,
}: {
  /** Why each tab with such edits has them; the dialog is closed without. */
  reasons: readonly { tabId: string; text: string }[] | undefined
  /** What closes: "Rocky" by default. */
  what?: string
  onKeepOpen: () => void
  onClose: () => void
}) {
  const keepOpen = useRef<HTMLButtonElement>(null)
  return (
    <AppDialog
      open={reasons !== undefined}
      onOpenChange={(open) => !open && onKeepOpen()}
      title="Close without saving?"
      initialFocus={keepOpen}
    >
      <p>These edits are lost if {what} closes now:</p>
      <ul className="max-h-40 list-disc overflow-y-auto pl-5 wrap-anywhere">
        {reasons?.map(({ tabId, text }) => (
          <li key={tabId}>{text}</li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <Button variant="destructive" onClick={onClose}>
          Close anyway
        </Button>
        <Button ref={keepOpen} onClick={onKeepOpen}>
          Keep open
        </Button>
      </div>
    </AppDialog>
  )
}
