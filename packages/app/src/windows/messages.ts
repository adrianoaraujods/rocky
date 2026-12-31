/** What the app's windows tell and ask each other (ADR-0046). */
import type {
  VaultDelta,
  VaultRef,
  WindowPlace,
  WindowsHost,
  WorkspaceSettings,
} from "@rocky/client"

import type { SavedWindow } from "../layout-persist.ts"
import type { ChangeOf } from "../text-merge.ts"
import type { Theme } from "../theme.ts"
import type { SidebarActions } from "../vault-sidebar.tsx"

/** The name of the window with the sidebars, as the shell has it. */
export const MAIN = "main"

/** What a window beside the main one starts with. */
export type Joined = {
  vault: VaultRef
  settings?: WorkspaceSettings
  theme: Theme
  /** The text of its own layout. */
  layout: string
}

/** What saves to ask for, before files are moved, copied or have links updated. */
export type SaveRequest =
  | { how: "move" | "copy"; path: string }
  | { how: "pages"; paths?: readonly string[] }

/** What became of the files as they moved. */
export type Moved = {
  renames: { from: string; to: string }[]
  rewritten: [string, ChangeOf][]
}

export type SidebarAction = keyof SidebarActions

export type WindowMessage =
  /** Asked of the main window by one that opened: `Joined`, or nothing. */
  | { type: "join" }
  /** Files were written in this window. */
  | { type: "changed"; delta: VaultDelta }
  | { type: "settings"; settings: WorkspaceSettings }
  | { type: "theme"; theme: Theme }
  /** Asked: the window saves what it has of the files. Fails when it cannot. */
  | ({ type: "save" } & SaveRequest)
  /** Asked of the main window: resolves once no other window moves files. */
  | { type: "turn"; id: string }
  | { type: "turn-over"; id: string }
  /** Asked: the window saves nothing in the files there until `moved`. */
  | { type: "moving"; id: string; path: string }
  | ({ type: "moved"; id: string } & Moved)
  /** Asked: saves everything, and gives the reasons for what it could not. */
  | { type: "leave" }
  /** What the main window is to keep of this one. */
  | { type: "layout"; text: string; place?: WindowPlace }
  /** Asked of the main window: opens a window. */
  | { type: "open"; window: SavedWindow }
  /** What only the main window can do, which comes forward for it. */
  | { type: "sidebar"; action: SidebarAction; args: string[] }
  | { type: "tool"; toolId: string; extra: boolean }
  | { type: "toggle-hidden-files" }

/** The windows of the app, where the shell can have more than one. */
export type AppWindows = {
  host: WindowsHost
  /** What this one starts with; the main window has none. */
  joined?: Joined
}

/** Asks the main window what `host`'s window shows; nothing when it is gone. */
export async function joinMain(
  host: WindowsHost,
): Promise<AppWindows | undefined> {
  if (host.name === MAIN) return { host }
  const message: WindowMessage = { type: "join" }
  const joined = (await host.ask(message, MAIN)) as Joined | undefined
  return joined && { host, joined }
}
