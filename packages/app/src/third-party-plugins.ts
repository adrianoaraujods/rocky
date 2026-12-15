import type { Client } from "@rocky/client"

import { type PluginManifest, parsePluginManifest } from "./plugins.ts"

/**
 * One folder of the vault's `.rocky/plugins/` (ADR-0029): its validated
 * manifest, or why it has none. A folder with a problem is still listed, so
 * the plugins tab can show it.
 */
export type InstalledPlugin = {
  /** The folder's name; a valid plugin's id is the same. */
  folder: string
  manifest?: PluginManifest
  error?: string
}

/**
 * Reads the vault's third-party plugin folders and validates their manifests.
 * The core lists nothing until the vault allows third-party plugins, so this
 * resolves to an empty list then. `builtIn` are the plugins that ship with
 * Rocky; a vault's plugin can never take one's id.
 */
export async function loadInstalledPlugins(
  client: Pick<Client, "listPlugins">,
  builtIn: readonly PluginManifest[],
): Promise<InstalledPlugin[]> {
  const folders = await client.listPlugins()
  return folders.map(({ id: folder, manifest: text }): InstalledPlugin => {
    const source = `.rocky/plugins/${folder}/rocky-plugin.json`
    if (text === null) {
      return { folder, error: `${source}: the folder has no rocky-plugin.json` }
    }
    try {
      const manifest = parsePluginManifest(text, source)
      if (manifest.id !== folder) {
        throw new Error(
          `${source}: id "${manifest.id}" must be the folder "${folder}"`,
        )
      }
      if (builtIn.some((plugin) => plugin.id === manifest.id)) {
        throw new Error(
          `${source}: "${manifest.id}" is the id of a built-in plugin`,
        )
      }
      if (manifest.contributes.documentTypes.some((type) => type.note)) {
        throw new Error(
          `${source}: only built-in plugins can contribute note document types`,
        )
      }
      return { folder, manifest }
    } catch (cause) {
      return {
        folder,
        error: cause instanceof Error ? cause.message : String(cause),
      }
    }
  })
}
