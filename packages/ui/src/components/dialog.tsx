import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { XIcon } from "lucide-react"
import { type ComponentProps, type ReactNode, useRef, useState } from "react"

import { cn } from "cn"

type PopupProps = ComponentProps<typeof DialogPrimitive.Popup>

export type AppDialogProps = {
  /** Whether the dialog is open. */
  open: boolean
  /** Called when the dialog asks to close (Escape, backdrop, close button). */
  onOpenChange: (open: boolean) => void
  /** The dialog's accessible name, shown as its heading. */
  title: string
  children: ReactNode
  /** What takes focus on opening; Base UI's default is the first tabbable element, the close button. */
  initialFocus?: PopupProps["initialFocus"]
  /**
   * Where focus goes after the dialog closes; Base UI's default is the trigger.
   * Focus the user took elsewhere while it was closing stays there.
   */
  finalFocus?: PopupProps["finalFocus"]
  /**
   * `top` pins the dialog near the top of the window, so that it does not move
   * as its content grows and shrinks. `center` is the default.
   */
  placement?: "center" | "top"
  /** Appears and disappears at once, whatever opened it. */
  instant?: boolean
  /** Extra classes for the popup panel. */
  className?: string
}

/**
 * Whether the last thing the user did was press a key. A dialog can be opened
 * by code far from the event that asked for it, so the event is not at hand.
 */
let keyboardLast = false
if (typeof document !== "undefined") {
  const capture = { capture: true, passive: true }
  document.addEventListener("keydown", () => (keyboardLast = true), capture)
  document.addEventListener(
    "pointerdown",
    () => (keyboardLast = false),
    capture,
  )
}

/**
 * A modal dialog: backdrop, popup, heading and a close button. The heading
 * stays in place while the content scrolls. Built on Base UI's Dialog, so
 * focus is trapped and Escape closes it. It fades and scales in for a pointer;
 * opened or closed from the keyboard, it is there or gone at once.
 */
export function AppDialog({
  open,
  onOpenChange,
  title,
  children,
  initialFocus,
  finalFocus,
  placement = "center",
  instant = false,
  className,
}: AppDialogProps) {
  const [change, setChange] = useState({ open, keyboard: keyboardLast })
  if (change.open !== open) setChange({ open, keyboard: keyboardLast })
  const still = instant || change.keyboard

  // The last popup, still known as it leaves the page.
  const popup = useRef<HTMLElement>(null)
  // A closing dialog leaves the page a frame later, or once it has faded. Base
  // UI gives focus back only then, and when told where to does so even if the
  // user has moved on, which would take their typing away from them.
  const focusAfter: PopupProps["finalFocus"] = (closeType) => {
    const active = document.activeElement
    if (active && active !== document.body && !popup.current?.contains(active))
      return false
    return typeof finalFocus === "function"
      ? finalFocus(closeType)
      : finalFocus instanceof Object
        ? finalFocus.current
        : finalFocus
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className={cn(
            "fixed inset-0 z-40 bg-black/40",
            !still &&
              "transition-opacity duration-(--duration-base) ease-(--ease-out-strong) data-ending-style:opacity-0 data-ending-style:duration-(--duration-fast) data-starting-style:opacity-0",
          )}
        />
        <DialogPrimitive.Popup
          initialFocus={initialFocus}
          ref={(element) => {
            if (element) popup.current = element
          }}
          finalFocus={finalFocus === undefined ? undefined : focusAfter}
          className={cn(
            "bg-popover text-popover-foreground fixed left-1/2 z-50 flex w-[calc(100%-1rem)] max-w-md -translate-x-1/2 flex-col overflow-hidden rounded-lg border shadow-lg outline-none",
            placement === "top"
              ? "top-[10svh] max-h-[80svh]"
              : "top-1/2 max-h-[85svh] -translate-y-1/2",
            !still &&
              "transition-[opacity,scale] duration-(--duration-base) ease-(--ease-out-strong) data-ending-style:opacity-0 data-ending-style:duration-(--duration-fast) data-starting-style:opacity-0 motion-safe:data-ending-style:scale-[0.98] motion-safe:data-starting-style:scale-[0.97]",
            className,
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-4 pb-2">
            <DialogPrimitive.Title className="min-w-0 truncate font-medium">
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Close
              aria-label={`Close ${title}`}
              title={`Close ${title}`}
              className="hover:bg-muted focus-visible:ring-ring/50 focus-visible:border-ring shrink-0 rounded-md border border-transparent p-1 transition-[background-color,scale] duration-(--duration-fast) ease-(--ease-out-strong) outline-none focus-visible:ring-3 motion-safe:active:not-focus-visible:scale-[0.97]"
            >
              <XIcon className="size-4" aria-hidden />
            </DialogPrimitive.Close>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pt-1 pb-4">
            {children}
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
