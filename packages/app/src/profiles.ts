import type { WorkspaceSettings } from "@rocky/client"

import { DEFAULT_ENABLED_PLUGINS } from "./plugins.ts"

/**
 * A preset offered when a vault is created or first opened (issue #106,
 * ADR-0031). It writes ordinary workspace settings once and is not recorded
 * anywhere afterwards: nothing in the vault says which profile was picked.
 */
export type Profile = {
  id: string
  name: string
  description: string
  /** The settings the profile writes. */
  settings: Required<
    Pick<WorkspaceSettings, "defaultNoteType" | "enabledPlugins">
  >
}

export const PROFILES: readonly Profile[] = [
  {
    id: "writing",
    name: "Writing",
    description:
      "Typst notes, with images, code files and PDFs. Turn on more in the workspace settings.",
    settings: {
      defaultNoteType: "typst",
      enabledPlugins: [...DEFAULT_ENABLED_PLUGINS],
    },
  },
  {
    id: "agents",
    name: "Developing with agents",
    description:
      "Markdown notes by default, which is what agents write, next to Typst notes. On desktop, terminals to run their CLIs.",
    settings: {
      defaultNoteType: "markdown",
      enabledPlugins: [...DEFAULT_ENABLED_PLUGINS, "markdown", "terminal"],
    },
  },
]

/** `settings` with the values `profile` writes; the rest is kept as it is. */
export function applyProfile(
  settings: WorkspaceSettings,
  profile: Profile,
): WorkspaceSettings {
  return {
    ...settings,
    defaultNoteType: profile.settings.defaultNoteType,
    enabledPlugins: [...profile.settings.enabledPlugins],
  }
}
