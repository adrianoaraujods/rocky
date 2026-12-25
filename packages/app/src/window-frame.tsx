import type { WindowHost } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import {
  CopyIcon,
  type LucideIcon,
  MinusIcon,
  SquareIcon,
  XIcon,
} from "lucide-react"
import { useEffect, useState } from "react"

// The window's frame where the app draws it (ADR-0033): the desktop shell
// without the system's title bar.

/** The app's window, and how to restart without losing pending edits. */
export type AppWindow = { host: WindowHost; restart: () => Promise<void> }

/** The room the controls take at the end of the window's top row. */
export const WINDOW_CONTROLS_WIDTH = 120
/** Room kept beside them that tabs never fill, to move the window by. */
export const WINDOW_GRIP = 24
/** The height of the title bar the app draws (`h-9`). */
export const TITLE_BAR_HEIGHT = 36

/**
 * Makes an element move the window when dragged, and maximise it on a double
 * click. Tauri's own script listens for the attribute, and leaves the buttons
 * and tabs inside alone.
 */
export function windowDrag(moves: boolean) {
  return moves ? { "data-tauri-drag-region": "deep" } : {}
}

/** Minimise, maximise and close, in the window's top right corner. */
export function WindowControls({
  host,
  onClose,
  className,
}: {
  host: WindowHost
  onClose: () => void
  className?: string
}) {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => host.watchMaximized(setMaximized), [host])
  return (
    <section
      aria-label="Window"
      data-window-controls=""
      className={cn("flex h-10 shrink-0", className)}
    >
      <ControlButton
        label="Minimize"
        icon={MinusIcon}
        onClick={() => void host.minimize()}
      />
      <ControlButton
        label={maximized ? "Restore" : "Maximize"}
        icon={maximized ? CopyIcon : SquareIcon}
        // Two sheets, the front one at the bottom left, as desktops draw it.
        iconClassName={maximized ? "size-3.5 -scale-x-100" : "size-3"}
        onClick={() => void host.toggleMaximize()}
      />
      <ControlButton
        label="Close"
        icon={XIcon}
        className="hover:bg-destructive hover:text-background dark:hover:bg-destructive"
        onClick={onClose}
      />
    </section>
  )
}

/** Fills the row to the window's edge, where a pointer stops by itself. */
function ControlButton({
  label,
  icon: Icon,
  iconClassName,
  className,
  onClick,
}: {
  label: string
  icon: LucideIcon
  iconClassName?: string
  className?: string
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "text-muted-foreground h-full w-10 rounded-none px-0 focus-visible:ring-inset",
        className,
      )}
    >
      <Icon aria-hidden className={iconClassName} />
    </Button>
  )
}

/** The title bar the app draws, above everything else in the window. */
export function TitleBar({
  host,
  title,
  onClose,
}: {
  host: WindowHost
  title: string
  onClose: () => void
}) {
  return (
    <header
      data-title-bar=""
      {...windowDrag(true)}
      className="bg-chrome text-muted-foreground fixed inset-x-0 top-0 z-50 flex h-9 items-center border-b select-none"
    >
      {/* As wide as the controls, so the title is in the middle. */}
      <span aria-hidden className="w-30 shrink-9999" />
      <span className="min-w-0 flex-1 truncate px-2 text-center text-xs">
        {title}
      </span>
      <WindowControls host={host} onClose={onClose} className="h-full" />
    </header>
  )
}
