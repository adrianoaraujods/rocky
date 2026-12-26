import {
  CircleCheckIcon,
  InfoIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

export { toast } from "sonner"

/** Sonner's own, Alt+T, types a character on macOS; Tab gets there too. */
const NO_HOTKEY: string[] = []

/** Clear of the safe areas, and of an on-screen keyboard over the page. */
const offset = (gap: string) => ({
  bottom: `calc(100dvh - var(--app-height) + var(--safe-bottom) + ${gap})`,
  right: `calc(var(--safe-right) + ${gap})`,
  left: `calc(var(--safe-left) + ${gap})`,
})
const OFFSET = offset("1rem")
const MOBILE_OFFSET = offset("0.75rem")

/**
 * Where the messages of `toast` show: the bottom right corner, over everything.
 * The page has one. It stays mounted, for screen readers to notice what comes.
 */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      hotkey={NO_HOTKEY}
      customAriaLabel="Notifications"
      offset={OFFSET}
      mobileOffset={MOBILE_OFFSET}
      icons={{
        success: <CircleCheckIcon className="text-success size-4" />,
        info: <InfoIcon className="text-info size-4" />,
        warning: <TriangleAlertIcon className="text-warning size-4" />,
        error: <OctagonXIcon className="text-destructive size-4" />,
        loading: (
          <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />
        ),
        close: <XIcon className="size-4" aria-hidden />,
      }}
      toastOptions={{
        // Sonner keeps the places and the motion; the look is Rocky's.
        unstyled: true,
        closeButtonAriaLabel: "Dismiss",
        classNames: {
          toast:
            "bg-popover text-popover-foreground font-sans flex w-(--width) items-center gap-2 rounded-lg border p-3 text-sm shadow-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          icon: "relative size-4 shrink-0",
          content: "min-w-0 flex-1",
          description: "text-muted-foreground",
          closeButton:
            "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring/50 order-last -my-1.5 -mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-3 pointer-coarse:size-11",
        },
      }}
      {...props}
    />
  )
}
