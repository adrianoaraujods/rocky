import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import type { ReactElement, ReactNode } from "react"

import { cn } from "cn"
import { useFinalFocus } from "../hooks/use-final-focus.ts"

export type PopoverProps = {
  open: boolean
  onOpenChange: PopoverPrimitive.Root.Props["onOpenChange"]
  /** The popover's accessible name. */
  label: string
  /** The button that opens it; it must take a ref. */
  trigger: ReactElement
  /** What takes focus on opening. */
  initialFocus?: PopoverPrimitive.Popup.Props["initialFocus"]
  /** Extra classes for the popup. */
  className?: string
  children: ReactNode
}

/**
 * Content over the page, beside the button that opens it. The page stays in
 * use around it; the focus goes back to the button, unless it was taken
 * elsewhere.
 */
export function Popover({
  open,
  onOpenChange,
  label,
  trigger,
  initialFocus,
  className,
  children,
}: PopoverProps) {
  const focusAfter = useFinalFocus(() => true)
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger render={trigger} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50"
        >
          <PopoverPrimitive.Popup
            aria-label={label}
            initialFocus={initialFocus}
            {...focusAfter}
            data-slot="popover-content"
            className={cn(
              "bg-popover text-popover-foreground max-h-(--available-height) max-w-(--available-width) origin-(--transform-origin) overflow-y-auto rounded-lg border shadow-md outline-none",
              "transition-[opacity,scale] duration-(--duration-fast) ease-(--ease-out-strong) data-ending-style:opacity-0 data-starting-style:opacity-0 motion-safe:data-ending-style:scale-[0.98] motion-safe:data-starting-style:scale-[0.97] data-instant:transition-none",
              className,
            )}
          >
            {children}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
