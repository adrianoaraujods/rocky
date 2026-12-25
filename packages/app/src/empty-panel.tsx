import { Button } from "@rocky/ui/components/button"
import { Kbd } from "@rocky/ui/components/kbd"
import {
  FilePlusIcon,
  FolderOpenIcon,
  SearchIcon,
  SquareTerminalIcon,
} from "lucide-react"

/** The keybinds of the commands an empty panel offers, as shown: `Ctrl+O`. */
export type EmptyPanelKeybinds = {
  newNote?: string
  quickOpen?: string
  commandPalette?: string
  switchVault?: string
}

/** What an empty main panel shows: the ways to put something in it. */
export function EmptyPanel({
  hasVault,
  keybinds = {},
  onNewNote,
  onQuickOpen,
  onCommandPalette,
  onSwitchVault,
}: {
  /** Whether a vault is open; without one there is nothing to open. */
  hasVault: boolean
  keybinds?: EmptyPanelKeybinds
  onNewNote: () => void
  onQuickOpen: () => void
  onCommandPalette: () => void
  onSwitchVault: () => void
}) {
  const shortcuts = [
    {
      label: "New note",
      icon: FilePlusIcon,
      keybind: keybinds.newNote,
      run: onNewNote,
    },
    {
      label: "Quick open",
      icon: SearchIcon,
      keybind: keybinds.quickOpen,
      run: onQuickOpen,
      disabled: !hasVault,
    },
    {
      label: "Command palette",
      icon: SquareTerminalIcon,
      keybind: keybinds.commandPalette,
      run: onCommandPalette,
    },
    {
      label: "Switch vault",
      icon: FolderOpenIcon,
      keybind: keybinds.switchVault,
      run: onSwitchVault,
    },
  ]
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4 in-data-vault-opening:invisible">
      <div className="m-auto flex w-full max-w-72 flex-col gap-1">
        <p className="text-muted-foreground px-2.5 pb-2 text-sm">
          No note is open.
        </p>
        {shortcuts.map(({ label, icon: Icon, keybind, run, disabled }) => (
          <Button
            key={label}
            variant="ghost"
            aria-label={label}
            aria-keyshortcuts={keybind?.replace("Ctrl", "Control")}
            disabled={disabled}
            onClick={run}
            className="w-full justify-start gap-2"
          >
            <Icon aria-hidden className="text-muted-foreground" />
            <span className="min-w-0 truncate">{label}</span>
            {keybind && <Kbd className="ml-auto">{keybind}</Kbd>}
          </Button>
        ))}
      </div>
    </div>
  )
}
