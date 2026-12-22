import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import type { LucideIcon } from "lucide-react"
import type { ComponentProps, ReactNode } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { describeSave, type SaveState } from "./use-autosave.ts"

/**
 * The bar at the top of a tab's content, the same for every document type:
 * one height, one kind of icon button. It is a size container, so controls
 * drop what they can spare (`@max-xs:hidden`) by the panel's width, not the
 * window's, and the bar never wraps to a second row.
 */
export function TabToolbar({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div data-tab-toolbar="" className="@container shrink-0 border-b">
      <div
        className={cn(
          "flex h-9 min-w-0 items-center gap-1 px-2 text-sm",
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

/** An icon button of a tab's toolbar; its label is also its tooltip. */
export function ToolbarButton({
  label,
  icon: Icon,
  pressed,
  ...props
}: Omit<ComponentProps<typeof Button>, "children" | "size" | "variant"> & {
  label: string
  icon: LucideIcon
  /** Whether a toggle button is on; omitted for a plain button. */
  pressed?: boolean
}) {
  return (
    <Button
      type="button"
      variant={pressed ? "secondary" : "ghost"}
      size="icon-sm"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      {...props}
    >
      <Icon aria-hidden />
    </Button>
  )
}

export function ToolbarSeparator() {
  return (
    <span
      aria-hidden
      className="bg-border mx-1 h-4 w-px shrink-0 @max-xs:hidden"
    />
  )
}

/** Where the open file is, taking the bar's free space and cut to fit it. */
export function ToolbarLocation({ file }: { file: OpenedPluginFile }) {
  // A file from outside the vault is known by an id, not a path.
  const location = file.outside ? file.name : file.path
  return (
    <span
      title={location}
      className="text-muted-foreground min-w-0 flex-1 truncate px-1 text-xs"
    >
      {location}
    </span>
  )
}

/**
 * The state of the tab's autosave. It lives in the bar so that it never moves
 * the text; a failure is spelled out below the bar by `SaveFailure`.
 */
export function ToolbarSaveStatus({ save }: { save: SaveState }) {
  return (
    <output className="text-muted-foreground min-w-0 truncate px-1 text-xs">
      {save.status === "failed" ? "Not saved" : describeSave(save)}
    </output>
  )
}
