import { Button } from "@rocky/ui/components/button"
import { Kbd } from "@rocky/ui/components/kbd"
import {
  FilePlusIcon,
  FolderOpenIcon,
  LayoutTemplateIcon,
  SearchIcon,
  SquareTerminalIcon,
} from "lucide-react"

import { NEW_FROM_TEMPLATE } from "./templates.ts"

/** The commands a New tab offers, by id. */
const OFFERED = [
  { id: "new-note", label: "New note", icon: FilePlusIcon },
  {
    id: "new-from-template",
    label: NEW_FROM_TEMPLATE,
    icon: LayoutTemplateIcon,
    needsVault: true,
  },
  { id: "quick-open", label: "Quick open", icon: SearchIcon, needsVault: true },
  { id: "command-palette", label: "Command palette", icon: SquareTerminalIcon },
  { id: "switch-vault", label: "Switch vault", icon: FolderOpenIcon },
]

/** What a New tab shows: the ways to put something in its place. */
export function NewTabPage({
  hasVault,
  offers,
  keybindOf,
  onRun,
}: {
  /** Whether a vault is open; without one there is nothing to open. */
  hasVault: boolean
  /** Whether the vault has this command: that of a plugin can be off. */
  offers: (commandId: string) => boolean
  /** The keybind a command has now, as shown: `Ctrl+O`. */
  keybindOf: (commandId: string) => string | undefined
  onRun: (commandId: string) => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
      <div className="m-auto flex w-full max-w-72 flex-col gap-1">
        {OFFERED.filter(({ id }) => offers(id)).map(
          ({ id, label, icon: Icon, needsVault }) => {
            const keybind = keybindOf(id)
            return (
              <Button
                key={id}
                variant="ghost"
                aria-label={label}
                aria-keyshortcuts={keybind?.replace("Ctrl", "Control")}
                disabled={needsVault && !hasVault}
                onClick={() => onRun(id)}
                className="w-full justify-start gap-2"
              >
                <Icon aria-hidden className="text-muted-foreground" />
                <span className="min-w-0 truncate">{label}</span>
                {keybind && <Kbd className="ml-auto">{keybind}</Kbd>}
              </Button>
            )
          },
        )}
      </div>
    </div>
  )
}
