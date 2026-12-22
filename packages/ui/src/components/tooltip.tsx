import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"
import { type ReactElement, type ReactNode, useState } from "react"

import { cn } from "cn"

export type TooltipProps = {
  /** What it says. It is not announced: name the element itself as well. */
  content: ReactNode
  side?: TooltipPrimitive.Positioner.Props["side"]
  /** Keeps it closed, such as while a menu covers the element. */
  disabled?: boolean
  /** The element it describes; it must take a ref and event handlers. */
  children: ReactElement
}

/**
 * Text beside an element that is hovered or has the keyboard focus. Moving
 * on to a neighbour within a `TooltipProvider` shows the next one at once.
 * Escape hides it and still does what it does without it, such as closing the
 * drawer the element is in.
 */
export function Tooltip({ content, side, disabled, children }: TooltipProps) {
  const [open, setOpen] = useState(false)
  return (
    <TooltipPrimitive.Root
      disabled={disabled}
      open={open}
      onOpenChange={(next, details) => {
        setOpen(next)
        if (details.reason !== "escape-key") return
        // Uncancelled, the primitive would keep the key for itself.
        details.cancel()
        details.allowPropagation()
      }}
    >
      <TooltipPrimitive.Trigger render={children} />
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          side={side}
          sideOffset={6}
          className="z-50 pointer-events-none"
        >
          <TooltipPrimitive.Popup
            role="tooltip"
            data-slot="tooltip"
            className={cn(
              "bg-popover text-popover-foreground max-w-72 rounded-md border px-2 py-1 text-xs wrap-anywhere shadow-md",
              "transition-opacity duration-(--duration-fast) ease-(--ease-out-strong) data-ending-style:opacity-0 data-starting-style:opacity-0 data-instant:transition-none",
            )}
          >
            {content}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

/** Shares one delay between the tooltips of a group of elements. */
export function TooltipProvider(props: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider {...props} />
}
