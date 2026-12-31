import { Button } from "@rocky/ui/components/button"
import {
  ContextMenuGroup,
  ContextMenuItem,
  DropdownMenu,
} from "@rocky/ui/components/context-menu"
import {
  FileIcon,
  FilePlusIcon,
  FileTextIcon,
  FileTypeIcon,
  LayoutTemplateIcon,
  type LucideIcon,
  SheetIcon,
  ShapesIcon,
} from "lucide-react"
import { createElement, useRef, useState } from "react"

import type { NewFileType } from "./new-files.ts"
import { NEW_FROM_TEMPLATE } from "./templates.ts"

/** The icons a plugin can name for the files it makes. */
const ICONS: Readonly<Record<string, LucideIcon>> = {
  "file-text": FileTextIcon,
  shapes: ShapesIcon,
  sheet: SheetIcon,
}

/** The icon of a new file: its type's, or a note's. */
export function NewFileIcon({
  type,
  className,
}: {
  type?: NewFileType
  className?: string
}) {
  const icon =
    type?.id === "typst"
      ? FileTypeIcon
      : ((type?.icon && Object.hasOwn(ICONS, type.icon)
          ? ICONS[type.icon]
          : undefined) ?? (!type || type.note ? FileTextIcon : FileIcon))
  return createElement(icon, { "aria-hidden": true, className })
}

/** Where a folder is, in words: "in Projects". */
export function placeOf(folder: string): string {
  return folder
    ? `in ${folder.slice(folder.lastIndexOf("/") + 1)}`
    : "at the top level"
}

/** One item for each type of file that can be made. */
export function NewFileItems({
  types,
  onPick,
}: {
  types: readonly NewFileType[]
  onPick: (type: NewFileType) => void
}) {
  return types.map((type) => (
    <ContextMenuItem
      key={type.key}
      icon={<NewFileIcon type={type} />}
      onClick={() => onPick(type)}
    >
      {type.name}
    </ContextMenuItem>
  ))
}

/** Asks for a template to make a file from. */
export function TemplateItem({ onClick }: { onClick: () => void }) {
  return (
    <ContextMenuItem
      icon={<LayoutTemplateIcon aria-hidden />}
      onClick={onClick}
    >
      {NEW_FROM_TEMPLATE}
    </ContextMenuItem>
  )
}

/** The file tree's New file button, with the types of file it can make. */
export function NewFileButton({
  folder,
  types,
  onPick,
  onTemplate,
}: {
  /** The folder the file goes in ("" is the vault root). */
  folder: string
  types: readonly NewFileType[]
  onPick: (type: NewFileType, opener: HTMLElement | null) => void
  /** Asks for a template; none are offered without it. */
  onTemplate?: (opener: HTMLElement | null) => void
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  // The name field takes the focus once a type is picked.
  const picked = useRef(false)
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) picked.current = false
        setOpen(next)
      }}
      finalFocus={() => !picked.current}
      trigger={
        <Button
          ref={button}
          variant="ghost"
          size="icon-sm"
          className="pointer-coarse:size-9"
          aria-label="New file"
          title={`New file ${placeOf(folder)}`}
        >
          <FilePlusIcon aria-hidden />
        </Button>
      }
    >
      <ContextMenuGroup label={`New file ${placeOf(folder)}`}>
        <NewFileItems
          types={types}
          onPick={(type) => {
            picked.current = true
            onPick(type, button.current)
          }}
        />
        {onTemplate && (
          <TemplateItem
            onClick={() => {
              picked.current = true
              onTemplate(button.current)
            }}
          />
        )}
      </ContextMenuGroup>
    </DropdownMenu>
  )
}
