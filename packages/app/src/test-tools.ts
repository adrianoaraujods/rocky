import { screen, within } from "@testing-library/react"
import type { UserEvent } from "@testing-library/user-event"

import { BUILT_IN_PLUGINS } from "./plugins.ts"
import { buildRegistry } from "./registry.ts"

/** The tools Rocky's own plugins register in a vault with default plugins. */
export const TOOLS = buildRegistry(BUILT_IN_PLUGINS, undefined).tools

/**
 * Opens the file that `element` stands for in a tab that stays, for a test with
 * several: without Ctrl, each file takes the place of the one before.
 */
export async function openInNewTab(
  user: UserEvent,
  element: Element,
): Promise<void> {
  await user.keyboard("{Control>}")
  await user.click(element)
  await user.keyboard("{/Control}")
}

/** The ribbon, whose actions a New tab has some of too. */
export function ribbon() {
  return within(screen.getByRole("region", { name: "Ribbon" }))
}

/** Adds a panel with a New tab, with the command that does. */
export async function splitPanel(user: UserEvent): Promise<void> {
  await user.keyboard("{Control>}p{/Control}")
  const palette = await screen.findByRole("dialog", { name: "Command palette" })
  await user.click(within(palette).getByRole("button", { name: "Split panel" }))
}
