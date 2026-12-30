import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete"
import type { ReactElement, ReactNode } from "react"

import { cn } from "cn"

/** A few suggestions under one heading. */
export type SuggestionGroup = { label: string; items: readonly string[] }

export type AutocompleteProps = {
  /** The field, an `Input`, which keeps its own value and handlers. */
  children: ReactElement
  /** What is in the field. */
  value: string
  /** What to offer for it, already filtered; groups without items are left out. */
  groups: readonly SuggestionGroup[]
  /** What an item shows; by default, its text. */
  renderItem?: (item: string) => ReactNode
  onPick: (item: string) => void
  onOpenChange?: (open: boolean) => void
}

/**
 * Suggestions under a field, which keeps the focus: the arrows go through them,
 * Enter takes the highlighted one and Escape puts them away. Any other text can
 * still be typed.
 */
export function Autocomplete({
  children,
  value,
  groups,
  renderItem = (item) => item,
  onPick,
  onOpenChange,
}: AutocompleteProps) {
  const shown = groups.filter(({ items }) => items.length > 0)
  return (
    <AutocompletePrimitive.Root
      items={shown}
      mode="none"
      openOnInputClick
      value={value}
      onValueChange={(next, { reason }) => {
        // The field tells of what is typed in it by itself.
        if (reason === "item-press") onPick(next)
      }}
      onOpenChange={(open) => onOpenChange?.(open)}
    >
      <AutocompletePrimitive.Input render={children} />
      <AutocompletePrimitive.Portal>
        <AutocompletePrimitive.Positioner
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50"
        >
          <AutocompletePrimitive.Popup
            data-covers-web-pages=""
            className={cn(
              "bg-popover text-popover-foreground max-h-[min(18rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) min-w-48 overflow-y-auto overscroll-contain rounded-md border p-1 text-sm shadow-md outline-none",
              shown.length === 0 && "hidden",
            )}
          >
            <AutocompletePrimitive.List>
              {(group: SuggestionGroup) => (
                <AutocompletePrimitive.Group
                  key={group.label}
                  items={group.items}
                >
                  <AutocompletePrimitive.GroupLabel className="text-muted-foreground px-2 py-1 text-xs">
                    {group.label}
                  </AutocompletePrimitive.GroupLabel>
                  <AutocompletePrimitive.Collection>
                    {(item: string) => (
                      <AutocompletePrimitive.Item
                        key={item}
                        value={item}
                        className="data-highlighted:bg-accent data-highlighted:text-accent-foreground flex min-h-7 cursor-default items-center gap-2 rounded-sm px-2 py-1 outline-none select-none pointer-coarse:min-h-9"
                      >
                        {renderItem(item)}
                      </AutocompletePrimitive.Item>
                    )}
                  </AutocompletePrimitive.Collection>
                </AutocompletePrimitive.Group>
              )}
            </AutocompletePrimitive.List>
          </AutocompletePrimitive.Popup>
        </AutocompletePrimitive.Positioner>
      </AutocompletePrimitive.Portal>
    </AutocompletePrimitive.Root>
  )
}
