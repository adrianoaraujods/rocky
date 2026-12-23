import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { CheckIcon } from "lucide-react"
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
            className="bg-popover text-popover-foreground max-h-(--available-height) min-w-48 overflow-y-auto overscroll-contain rounded-md border p-1 shadow-md outline-none"
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

/** A line between groups of actions. */
export function ContextMenuSeparator() {
  return <MenuPrimitive.Separator className="bg-border -mx-1 my-1 h-px" />
}

export function ContextMenuItem({
  className,
  shortcut,
  checked,
  children,
  ...props
}: MenuPrimitive.Item.Props & {
  /** The keys that do the same, as shown to the user. */
  shortcut?: string
  /** For one choice of several: whether it is the one in effect. */
  checked?: boolean
}) {
  return (
    <MenuPrimitive.Item
      data-slot="context-menu-item"
      {...(checked !== undefined && {
        role: "menuitemradio",
        "aria-checked": checked,
      })}
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground flex min-h-7 cursor-default items-center justify-between gap-6 rounded-sm px-2 py-1 text-sm outline-none select-none data-disabled:opacity-50 pointer-coarse:min-h-11",
        className,
      )}
      {...props}
    >
      <span>{children}</span>
      {shortcut && (
        <Kbd aria-hidden className="pointer-coarse:hidden">
          {shortcut}
        </Kbd>
      )}
      {checked && <CheckIcon aria-hidden className="size-4" />}
    </MenuPrimitive.Item>
  )
}
