import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import type { ReactNode } from "react"

import { cn } from "cn"
import { Kbd } from "./kbd.tsx"

export type ContextMenuProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The menu's accessible name. */
  label: string
  /** Where it opens: at a point of the window, or below an element. */
  anchor: { x: number; y: number } | Element | undefined
  /** Where the focus goes when it closes. */
  finalFocus?: MenuPrimitive.Popup.Props["finalFocus"]
  children: ReactNode
}

function pointAnchor({ x, y }: { x: number; y: number }) {
  return { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }
}

/**
 * A menu of actions on one thing, opened by its owner: from a right click, or
 * from the keyboard. It appears at once, as system menus do.
 */
export function ContextMenu({
  open,
  onOpenChange,
  label,
  anchor,
  finalFocus,
  children,
}: ContextMenuProps) {
  return (
    <MenuPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          anchor={
            anchor && !(anchor instanceof Element)
              ? pointAnchor(anchor)
              : anchor
          }
          align="start"
          sideOffset={2}
          className="z-50 outline-none"
        >
          <MenuPrimitive.Popup
            aria-label={label}
            finalFocus={finalFocus}
            data-slot="context-menu"
            className="bg-popover text-popover-foreground min-w-48 rounded-md border p-1 shadow-md outline-none"
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

export function ContextMenuItem({
  className,
  shortcut,
  children,
  ...props
}: MenuPrimitive.Item.Props & {
  /** The keys that do the same, as shown to the user. */
  shortcut?: string
}) {
  return (
    <MenuPrimitive.Item
      data-slot="context-menu-item"
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground flex min-h-7 cursor-default items-center justify-between gap-6 rounded-sm px-2 py-1 text-sm outline-none select-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <span>{children}</span>
      {shortcut && <Kbd aria-hidden>{shortcut}</Kbd>}
    </MenuPrimitive.Item>
  )
}
