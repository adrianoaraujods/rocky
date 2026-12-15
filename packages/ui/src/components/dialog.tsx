import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { XIcon } from "lucide-react"
import type { ComponentProps, ReactNode } from "react"

import { cn } from "cn"

export type AppDialogProps = {
  /** Whether the dialog is open. */
  open: boolean
  /** Called when the dialog asks to close (Escape, backdrop, close button). */
  onOpenChange: (open: boolean) => void
  /** The dialog's accessible name, shown as its heading. */
  title: string
  children: ReactNode
  /** Where focus goes after the dialog closes; Base UI's default is the trigger. */
  finalFocus?: ComponentProps<typeof DialogPrimitive.Popup>["finalFocus"]
  /** Extra classes for the popup panel. */
  className?: string
}

/**
 * A centered modal dialog: backdrop, popup, heading and a close button.
 * Built on Base UI's Dialog, so focus is trapped and Escape closes it.
 */
export function AppDialog({
  open,
  onOpenChange,
  title,
  children,
  finalFocus,
  className,
}: AppDialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className={cn(
            "fixed inset-0 z-40 bg-black/40 transition-opacity duration-150",
            "data-ending-style:opacity-0 data-starting-style:opacity-0",
          )}
        />
        <DialogPrimitive.Popup
          finalFocus={finalFocus}
          className={cn(
            "bg-background fixed top-1/2 left-1/2 z-50 flex max-h-[85svh] w-full max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-2 overflow-y-auto rounded-lg border p-4 shadow-lg",
            "data-ending-style:opacity-0 data-starting-style:opacity-0",
            className,
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <DialogPrimitive.Title className="font-medium">
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Close
              aria-label={`Close ${title}`}
              title={`Close ${title}`}
              className="hover:bg-muted rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <XIcon className="size-4" aria-hidden />
            </DialogPrimitive.Close>
          </div>
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
