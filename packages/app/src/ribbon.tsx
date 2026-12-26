import { Button } from "@rocky/ui/components/button"
import { Kbd } from "@rocky/ui/components/kbd"
import { Tooltip, TooltipProvider } from "@rocky/ui/components/tooltip"
import {
  ArrowLeftRightIcon,
  CommandIcon,
  type LucideIcon,
  MoonIcon,
  SettingsIcon,
  SunIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react"
import type { ReactNode } from "react"

import { AfterDelay } from "./tab-state.tsx"
import type { Theme } from "./theme.ts"
import { windowDrag } from "./window-frame.tsx"

/** How long the server is away before the ribbon says so. */
const DISCONNECTED_DELAY_MS = 2000

/** What the ribbon's lower end offers; without a vault, only the theme. */
export type RibbonActions = {
  theme: Theme
  onToggleTheme: () => void
  onCommandPalette?: () => void
  commandPaletteKeybind?: string
  onTrash?: () => void
  onSettings?: () => void
  onSwitchVault?: () => void
  switchVaultKeybind?: string
}

/**
 * The strip of icons down the window's left side (ADR-0032): the left
 * sidebar's toggle, its tools, and the actions on the whole app. It stays when
 * the sidebar collapses, so a tool is always one click away. On a phone it is
 * inside the left sidebar's drawer.
 */
export function Ribbon({
  toggle,
  movesWindow = false,
  disconnected = false,
  children,
  ...actions
}: RibbonActions & {
  /** The left sidebar's toggle; a drawer has none. */
  toggle?: ReactNode
  /** Whether dragging the ribbon, between its buttons, moves the window. */
  movesWindow?: boolean
  /** The server that has the vault cannot be reached now. */
  disconnected?: boolean
  /** The tab strips of the left sidebar's panels. */
  children?: ReactNode
}) {
  return (
    <section
      aria-label="Ribbon"
      data-ribbon=""
      {...windowDrag(movesWindow)}
      className="bg-chrome relative flex w-11 shrink-0 flex-col"
    >
      <span
        aria-hidden
        className="bg-border absolute inset-y-0 right-0 z-10 w-px"
      />
      {toggle !== undefined && (
        <div className="flex h-10 shrink-0 items-center justify-center">
          {toggle}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-1 pt-0.5">
        {children}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-0.5 py-1.5 in-data-[vault-opening=unknown]:invisible">
        <TooltipProvider>
          {disconnected && <DisconnectedSign />}
          <RibbonFooter {...actions} />
        </TooltipProvider>
      </div>
    </section>
  )
}

const DISCONNECTED =
  "The server is unreachable. Your edits are saved once it is back."

/** Shows once it has lasted: most connections are back before anyone looks. */
function DisconnectedSign() {
  return (
    <AfterDelay ms={DISCONNECTED_DELAY_MS}>
      <Tooltip side="right" content={DISCONNECTED}>
        <output
          aria-label={DISCONNECTED}
          className="text-warning flex size-8 items-center justify-center"
        >
          <UnplugIcon aria-hidden className="size-4" />
        </output>
      </Tooltip>
    </AfterDelay>
  )
}

function RibbonFooter({
  theme,
  onToggleTheme,
  onCommandPalette,
  commandPaletteKeybind,
  onTrash,
  onSettings,
  onSwitchVault,
  switchVaultKeybind,
}: RibbonActions) {
  return (
    <>
      {onCommandPalette && (
        <RibbonButton
          label="Command palette"
          keybind={commandPaletteKeybind}
          icon={CommandIcon}
          onClick={onCommandPalette}
        />
      )}
      {onTrash && (
        <RibbonButton label="Trash" icon={Trash2Icon} onClick={onTrash} />
      )}
      <ThemeButton theme={theme} onToggleTheme={onToggleTheme} />
      {onSettings && (
        <RibbonButton
          label="Workspace settings"
          icon={SettingsIcon}
          onClick={onSettings}
        />
      )}
      {onSwitchVault && (
        <RibbonButton
          label="Switch vault"
          keybind={switchVaultKeybind}
          icon={ArrowLeftRightIcon}
          onClick={onSwitchVault}
        />
      )}
    </>
  )
}

/** Switches between light and dark. */
export function ThemeButton({
  theme,
  onToggleTheme,
}: Pick<RibbonActions, "theme" | "onToggleTheme">) {
  return (
    <RibbonButton
      label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
      icon={theme === "dark" ? SunIcon : MoonIcon}
      onClick={onToggleTheme}
    />
  )
}

function RibbonButton({
  label,
  keybind,
  icon: Icon,
  onClick,
}: {
  label: string
  keybind?: string
  icon: LucideIcon
  onClick: () => void
}) {
  return (
    <Tooltip
      side="right"
      content={
        <span className="flex items-center gap-2">
          {label}
          {keybind && <Kbd>{keybind}</Kbd>}
        </span>
      }
    >
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        aria-keyshortcuts={keybind?.replace("Ctrl", "Control")}
        onClick={onClick}
        className="text-muted-foreground"
      >
        <Icon aria-hidden />
      </Button>
    </Tooltip>
  )
}
