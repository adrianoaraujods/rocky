import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { Children, Fragment, type ReactElement, type ReactNode } from "react"

import { cn } from "cn"
import { useFinalFocus } from "../hooks/use-final-focus.ts"
import { Kbd } from "./kbd.tsx"
import { Tooltip } from "./tooltip.tsx"

export type ContextMenuProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The menu's accessible name. */
  label: string
  /** Where it opens: at a point of the window, or below an element. */
  anchor: { x: number; y: number } | Element | undefined
  /** Where the focus goes when it closes, unless the user took it elsewhere. */
  finalFocus?: MenuPrimitive.Popup.Props["finalFocus"]
  children: ReactNode
}

export type DropdownMenuProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The button that opens it, whose name is the menu's; it must take a ref. */
  trigger: ReactElement
  /**
   * Where the focus goes when it closes, unless the user took it elsewhere; the
   * button by default.
   */
  finalFocus?: MenuPrimitive.Popup.Props["finalFocus"]
  children: ReactNode
}

const ITEM =
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground flex min-h-7 cursor-default items-center gap-2 rounded-sm px-2 py-1 text-sm outline-none select-none data-disabled:opacity-50 pointer-coarse:min-h-10 [&>svg]:text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0"

const POPUP =
  "bg-popover text-popover-foreground max-h-(--available-height) max-w-(--available-width) min-w-48 overflow-y-auto rounded-md border p-1 shadow-md outline-none"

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
  const focusAfter = useFinalFocus(finalFocus)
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
            {...focusAfter}
            data-slot="context-menu"
            className={POPUP}
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

/** A button's menu, with the same items as a `ContextMenu`. */
export function DropdownMenu({
  open,
  onOpenChange,
  trigger,
  finalFocus,
  children,
}: DropdownMenuProps) {
  const focusAfter = useFinalFocus(finalFocus)
  return (
    <MenuPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <MenuPrimitive.Trigger render={trigger} />
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          align="start"
          sideOffset={2}
          collisionPadding={8}
          className="z-50 outline-none"
        >
          <MenuPrimitive.Popup
            {...focusAfter}
            data-slot="dropdown-menu"
            className={POPUP}
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

/** Items that belong together, under a label that names them. */
export function ContextMenuGroup({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <MenuPrimitive.Group>
      <MenuPrimitive.GroupLabel className="text-muted-foreground max-w-64 truncate px-2 py-1 text-xs">
        {label}
      </MenuPrimitive.GroupLabel>
      {children}
    </MenuPrimitive.Group>
  )
}

/** Items that belong together, without a visible label. */
export function ContextMenuItems({
  label,
  className,
  children,
}: {
  /** What they are, to a screen reader. */
  label: string
  className?: string
  children: ReactNode
}) {
  return (
    <MenuPrimitive.Group aria-label={label} className={className}>
      {children}
    </MenuPrimitive.Group>
  )
}

export function ContextMenuSeparator() {
  return <MenuPrimitive.Separator className="bg-border -mx-1 my-1 h-px" />
}

/**
 * Items in sections, with a line between two that have any: one whose items are
 * all left out (`false`, `undefined`) leaves no line either.
 */
export function ContextMenuSections({
  sections,
}: {
  sections: readonly ReactNode[]
}) {
  return sections
    .map((section) => Children.toArray(section))
    .filter((items) => items.length > 0)
    .map((items, index) => (
      // Sections keep their order while the menu is open.
      // oxlint-disable-next-line react/no-array-index-key
      <Fragment key={index}>
        {index > 0 && <ContextMenuSeparator />}
        {items}
      </Fragment>
    ))
}

export function ContextMenuItem({
  className,
  icon,
  shortcut,
  checked,
  toggles,
  unavailable,
  destructive,
  disabled,
  children,
  ...props
}: MenuPrimitive.Item.Props & {
  icon?: ReactNode
  /** The keys that do the same, as shown to the user. */
  shortcut?: string
  /** For one choice of several: whether it is the one in effect. */
  checked?: boolean
  /** `checked` says whether it is on, whatever the other items are. */
  toggles?: boolean
  /**
   * Why it cannot be used now: it is disabled then, and says so under the
   * pointer and with the keyboard on it.
   */
  unavailable?: string
  /** It takes something away, which its colour says. */
  destructive?: boolean
}) {
  const item = (
    <MenuPrimitive.Item
      data-slot="context-menu-item"
      disabled={disabled || unavailable !== undefined}
      aria-description={unavailable}
      {...(checked !== undefined && {
        role: toggles ? "menuitemcheckbox" : "menuitemradio",
        "aria-checked": checked,
      })}
      className={cn(
        ITEM,
        destructive &&
          "text-destructive data-highlighted:text-destructive data-highlighted:bg-destructive/10 dark:data-highlighted:bg-destructive/20 [&>svg]:text-destructive",
        className,
      )}
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
      {shortcut && (
        <Kbd aria-hidden className="ml-4 pointer-coarse:hidden">
          {shortcut}
        </Kbd>
      )}
      {checked && <CheckIcon aria-hidden />}
    </MenuPrimitive.Item>
  )
  return unavailable === undefined ? (
    item
  ) : (
    <Tooltip content={unavailable} side="right">
      {item}
    </Tooltip>
  )
}

/**
 * An item that opens more items beside it: on hover, with the right arrow key,
 * Enter or a tap.
 */
export function ContextSubmenu({
  icon,
  label,
  children,
}: {
  icon?: ReactNode
  /** What the item says, and the submenu's accessible name. */
  label: string
  children: ReactNode
}) {
  return (
    <MenuPrimitive.SubmenuRoot>
      <MenuPrimitive.SubmenuTrigger
        data-slot="context-submenu-trigger"
        className={cn(
          ITEM,
          "data-popup-open:bg-accent data-popup-open:text-accent-foreground",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1">{label}</span>
        <ChevronRightIcon aria-hidden />
      </MenuPrimitive.SubmenuTrigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          // Its first item is level with the one that opened it.
          alignOffset={-5}
          collisionPadding={8}
          className="z-50 outline-none"
        >
          <MenuPrimitive.Popup
            aria-label={label}
            data-slot="context-submenu"
            className={POPUP}
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.SubmenuRoot>
  )
}
