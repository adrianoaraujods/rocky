import type { PropertyHiding, PropertyType, PropertyValue } from "@rocky/client"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSections,
} from "@rocky/ui/components/context-menu"
import { cn } from "@rocky/ui/lib/utils"
import { EyeIcon, EyeOffIcon, SparklesIcon, Trash2Icon } from "lucide-react"
import type { KeyboardEvent, PointerEvent } from "react"

import { propertyKind, TYPE_KINDS } from "./property-kind.ts"
import type { KeyType } from "./property-types.tsx"

/** In the order of the menu. */
const TYPES: readonly PropertyType[] = [
  "checkbox",
  "date",
  "datetime",
  "list",
  "number",
  "text",
]

/** What the property `name` holds, as an icon before its name. */
export function KindIcon({
  name,
  value,
  type,
}: {
  name: string
  value: PropertyValue
  type: PropertyType | undefined
}) {
  const kind = propertyKind(name, value, type)
  return (
    <span title={kind.name} className="shrink-0">
      <kind.Icon
        className="size-4"
        aria-hidden={false}
        aria-label={kind.name}
      />
    </span>
  )
}

const labelOf = (name: string) => `Options for ${name}`

/**
 * The icon of a property that can be changed: a button that opens its menu, and
 * what the property is dragged by.
 */
export function PropertyButton({
  name,
  value,
  type,
  open,
  onOpen,
  onPress,
  onStep,
}: {
  name: string
  value: PropertyValue
  type: PropertyType | undefined
  /** Whether its menu is open. */
  open: boolean
  /** Opens its menu, below the button. */
  onOpen: (button: HTMLElement) => void
  /** Starts a drag; not there while there is nothing to move it past. */
  onPress?: (event: PointerEvent<HTMLElement>) => void
  /** Moves it with the keyboard. */
  onStep?: (event: KeyboardEvent<HTMLElement>) => void
}) {
  return (
    <button
      type="button"
      aria-label={labelOf(name)}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-keyshortcuts={onStep && "Alt+ArrowUp Alt+ArrowDown"}
      className={cn(
        "focus-visible:ring-ring -m-1 rounded-sm p-1 outline-none select-none focus-visible:ring-2",
        onPress && "cursor-grab",
      )}
      onPointerDown={onPress}
      onKeyDown={onStep}
      onClick={(event) => onOpen(event.currentTarget)}
      onContextMenu={(event) => {
        // A long press of a finger, which drags.
        if (event.defaultPrevented) return
        event.preventDefault()
        onOpen(event.currentTarget)
      }}
    >
      <KindIcon name={name} value={value} type={type} />
    </button>
  )
}

/**
 * The menu of a property: its type and whether it is hidden, in every note, and
 * what removes it from this one.
 */
export function PropertyMenu({
  open,
  anchor,
  name,
  value,
  keyType,
  hiding,
  hidden,
  onClose,
  focusAfter,
  onChoose,
  onHide,
  onRemove,
}: {
  open: boolean
  anchor: HTMLElement
  name: string
  value: PropertyValue
  /** None for a reserved key, whose type cannot be changed. */
  keyType: KeyType | undefined
  /** When it is hidden; none when it always shows. */
  hiding: PropertyHiding | undefined
  /** Whether that is now, with the value it has. */
  hidden: boolean
  onClose: () => void
  /** Gives the focus to what has it once the menu has closed. */
  focusAfter: () => void
  onChoose: (type: PropertyType | null) => void
  onHide: (hiding: PropertyHiding | null) => void
  onRemove: () => void
}) {
  const automatic = !keyType
    ? "Reserved"
    : keyType.automatic
      ? TYPE_KINDS[keyType.automatic].name
      : propertyKind(name, value).name
  const unavailable = keyType
    ? undefined
    : `Rocky gives “${name}” its meaning, so its type cannot be changed.`
  const types = [
    <ContextMenuItem
      key="automatic"
      icon={<SparklesIcon />}
      checked={!keyType?.chosen}
      onClick={() => {
        if (keyType) onChoose(null)
      }}
    >
      Automatic ({automatic})
    </ContextMenuItem>,
    ...TYPES.map((type) => {
      const { name: label, Icon } = TYPE_KINDS[type]
      return (
        <ContextMenuItem
          key={type}
          icon={<Icon />}
          checked={keyType?.chosen === type}
          unavailable={unavailable}
          onClick={() => onChoose(type)}
        >
          {label}
        </ContextMenuItem>
      )
    }),
  ]
  const visibility = hidden ? (
    <ContextMenuItem icon={<EyeIcon />} onClick={() => onHide(null)}>
      Show property
    </ContextMenuItem>
  ) : (
    [
      <ContextMenuItem
        key="always"
        icon={<EyeOffIcon />}
        onClick={() => onHide("always")}
      >
        Hide property
      </ContextMenuItem>,
      <ContextMenuItem
        key="empty"
        icon={hiding ? <EyeIcon /> : <EyeOffIcon />}
        onClick={() => onHide(hiding ? null : "empty")}
      >
        {hiding ? "Show empty property" : "Hide empty property"}
      </ContextMenuItem>,
    ]
  )
  return (
    <ContextMenu
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      label={labelOf(name)}
      anchor={anchor}
      finalFocus={() => {
        focusAfter()
        return false
      }}
    >
      <ContextMenuSections
        sections={[
          types,
          visibility,
          <ContextMenuItem
            key="remove"
            icon={<Trash2Icon />}
            className="text-destructive data-highlighted:text-destructive [&>svg]:text-destructive"
            onClick={onRemove}
          >
            Remove
          </ContextMenuItem>,
        ]}
      />
    </ContextMenu>
  )
}
