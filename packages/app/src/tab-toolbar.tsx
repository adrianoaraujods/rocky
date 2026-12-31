import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import { ArrowLeftIcon, ArrowRightIcon, type LucideIcon } from "lucide-react"
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
} from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { useFolderTitles } from "./note-icons.tsx"
import { describeSave, type SaveState } from "./use-autosave.ts"

/** The notes visited, which every content tab's bar goes through. */
export type NoteHistory = {
  canGoBack: boolean
  canGoForward: boolean
  /** Goes that many notes forward, or back when negative. */
  go: (step: -1 | 1) => void
}

/** The open vault's history; undefined without a vault. */
export const NoteHistoryContext = createContext<NoteHistory | undefined>(
  undefined,
)

/** Shows the file or folder at a path in the file tree; undefined without a
 * vault. */
export const ShowInTreeContext = createContext<
  ((path: string) => void) | undefined
>(undefined)

/**
 * The bar at the top of a tab's content, the same for every document type:
 * one height, one kind of icon button, Back and Forward first. It is a size container, so controls
 * drop what they can spare (`@max-xs:hidden`) by the panel's width, not the
 * window's, and the bar never wraps to a second row.
 */
export function TabToolbar({
  className,
  ownHistory = false,
  children,
}: {
  className?: string
  /** The tab goes back and forward by itself, as a web page does. */
  ownHistory?: boolean
  children?: ReactNode
}) {
  const history = useContext(NoteHistoryContext)
  return (
    <div data-tab-toolbar="" className="@container shrink-0">
      <div
        className={cn(
          "flex h-10 min-w-0 items-center gap-1 px-2 text-sm",
          className,
        )}
      >
        {history && !ownHistory && (
          <div className="text-muted-foreground flex shrink-0">
            <ToolbarButton
              label="Back"
              icon={ArrowLeftIcon}
              disabled={!history.canGoBack}
              onClick={() => history.go(-1)}
            />
            <ToolbarButton
              label="Forward"
              icon={ArrowRightIcon}
              className="@max-3xs:hidden"
              disabled={!history.canGoForward}
              onClick={() => history.go(1)}
            />
          </div>
        )}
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

/**
 * Where the open file is, taking the bar's free space: each folder, and the
 * file itself, leads to its row in the file tree. The folders give way before
 * the file's own name does, but for one that has the keyboard's focus.
 */
export function ToolbarLocation({ file }: { file: OpenedPluginFile }) {
  const showInTree = useContext(ShowInTreeContext)
  const titles = useFolderTitles()
  // A file from outside the vault is known by an id, not a path.
  const location = file.outside ? file.name : file.path
  const show = file.outside ? undefined : showInTree
  const parts = location.split("/")
  const name = parts.pop() ?? ""
  return (
    <span className="group/location text-muted-foreground flex min-w-0 flex-1 items-center px-1 text-xs">
      {parts.map((folder, index) => {
        const path = parts.slice(0, index + 1).join("/")
        return (
          <span
            key={path}
            data-folder=""
            className="flex min-w-0 items-center overflow-hidden has-focus-visible:max-w-1/2 has-focus-visible:shrink-0"
          >
            <LocationPart path={path} show={show}>
              {(!file.outside && titles.get(path)) || folder}
            </LocationPart>
            <span className="shrink-0 whitespace-pre"> / </span>
          </span>
        )
      })}
      <LocationPart
        path={location}
        show={show}
        className="text-foreground/80 max-w-full shrink-0 group-has-[[data-folder]_:focus-visible]/location:shrink"
      >
        {name}
      </LocationPart>
    </span>
  )
}

/** One name in a location: a button when `show` can lead to it. */
function LocationPart({
  path,
  show,
  className,
  children,
}: {
  path: string
  show: ((path: string) => void) | undefined
  className?: string
  children: string
}) {
  if (!show)
    return (
      <span title={path} className={cn("min-w-0 truncate", className)}>
        {children}
      </span>
    )
  return (
    <button
      type="button"
      title={`Show ${path} in the file tree`}
      onClick={() => show(path)}
      className={cn(
        "hover:text-foreground focus-visible:ring-ring h-8 min-w-0 truncate rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset",
        className,
      )}
    >
      {children}
    </button>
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
