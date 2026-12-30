import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete"
import { type ReactElement, type ReactNode, useRef, useState } from "react"

/** A few suggestions, under a heading if they have one. */
export type SuggestionGroup = { label?: string; items: readonly string[] }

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
  /** Whether to have suggestions ready; without any, nothing shows. */
  onOpenChange?: (open: boolean) => void
}

// Whether the focus is being given by `focusQuietly`.
let quiet = false

/**
 * Gives `field` the focus without its suggestions, for when the app moves it.
 * They would hide the rest of the page from screen readers, and with it what
 * comes of what the user just did.
 */
export function focusQuietly(field: HTMLElement | null | undefined) {
  quiet = true
  field?.focus()
  quiet = false
}

/**
 * Suggestions under a field, there from when it gets the focus, which it keeps:
 * the arrows go through them, Enter and Tab take the highlighted one and Escape
 * puts them away. Any other text can still be typed.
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
  const [wanted, setWanted] = useState(false)
  const open = wanted && shown.length > 0
  const want = (next: boolean) => {
    setWanted(next)
    onOpenChange?.(next)
  }
  const popup = useRef<HTMLDivElement>(null)
  const highlighted = useRef<string>(undefined)
  return (
    <AutocompletePrimitive.Root
      items={shown}
      mode="none"
      openOnInputClick
      open={open}
      // Else Enter takes what the pointer rests on in place of what was typed.
      highlightItemOnHover={false}
      onItemHighlighted={(item) => {
        highlighted.current = item
      }}
      value={value}
      onValueChange={(next, { reason }) => {
        // The field tells of what is typed in it by itself.
        if (reason === "item-press") onPick(next)
      }}
      onOpenChange={want}
    >
      <AutocompletePrimitive.Input
        render={children}
        onFocus={() => {
          if (!quiet) want(true)
        }}
        onBlur={(event) => {
          if (!popup.current?.contains(event.relatedTarget)) want(false)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === "Tab" && open && highlighted.current !== undefined)
            onPick(highlighted.current)
          // Also what is not shown for want of suggestions: it would show once
          // what was typed is entered or undone.
          if (["Enter", "Escape", "Tab"].includes(event.key)) want(false)
        }}
      />
      <AutocompletePrimitive.Portal>
        <AutocompletePrimitive.Positioner
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50"
        >
          <AutocompletePrimitive.Popup
            ref={popup}
            data-covers-web-pages=""
            className="bg-popover text-popover-foreground max-h-[min(18rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) min-w-48 overflow-y-auto overscroll-contain rounded-md border p-1 text-sm shadow-md outline-none"
          >
            <AutocompletePrimitive.List>
              {(group: SuggestionGroup) => (
                <AutocompletePrimitive.Group
                  key={group.label ?? ""}
                  items={group.items}
                >
                  {group.label !== undefined && (
                    <AutocompletePrimitive.GroupLabel className="text-muted-foreground px-2 py-1 text-xs">
                      {group.label}
                    </AutocompletePrimitive.GroupLabel>
                  )}
                  <AutocompletePrimitive.Collection>
                    {(item: string) => (
                      <AutocompletePrimitive.Item
                        key={item}
                        value={item}
                        className="hover:bg-accent data-highlighted:bg-accent data-highlighted:text-accent-foreground flex min-h-7 cursor-default items-center gap-2 rounded-sm px-2 py-1 outline-none select-none pointer-coarse:min-h-9"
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
