import codeManifest from "./plugins/code/rocky-plugin.json"
import imageManifest from "./plugins/image/rocky-plugin.json"
import markdownManifest from "./plugins/markdown/rocky-plugin.json"

/** The plugin API version this version of Rocky implements. */
export const PLUGIN_API_VERSION = 1

/** Plugins enabled when a vault has no `enabledPlugins` setting yet. */
export const DEFAULT_ENABLED_PLUGINS = ["image", "code"] as const

export type PluginTier =
  | "data"
  | "declarative"
  | "sandboxed-ui"
  | "trusted-worker"

export type PluginPlatform = "desktop" | "web" | "android"

export type PluginDocumentType = {
  id: string
  name: string
  extensions: string[]
  /** Whether files of this type take part in note rules (ADR-0027). */
  note: boolean
  /** The built-in view this declarative contribution reuses. */
  view: string
}

export type PluginManifest = {
  id: string
  name: string
  version: string
  apiVersion: number
  platforms: PluginPlatform[]
  tier: PluginTier
  permissions: string[]
  contributes: {
    documentTypes: PluginDocumentType[]
    tools?: Record<string, unknown>[]
    commands?: Record<string, unknown>[]
    keybindings?: Record<string, unknown>[]
    settings?: Record<string, unknown>[]
  }
}

export type RegisteredDocumentType = PluginDocumentType & {
  pluginId: string
}

const TIERS: readonly PluginTier[] = [
  "data",
  "declarative",
  "sandboxed-ui",
  "trusted-worker",
]
const PLATFORMS: readonly PluginPlatform[] = ["desktop", "web", "android"]
const MANIFEST_KEYS = new Set([
  "$schema",
  "id",
  "name",
  "version",
  "apiVersion",
  "platforms",
  "tier",
  "permissions",
  "contributes",
])
const CONTRIBUTION_KEYS = new Set([
  "documentTypes",
  "tools",
  "commands",
  "keybindings",
  "settings",
])
const DOCUMENT_TYPE_KEYS = new Set(["id", "name", "extensions", "note", "view"])

function problem(source: string, path: string, message: string): never {
  throw new Error(`${source}: ${path} ${message}`)
}

function object(
  value: unknown,
  source: string,
  path: string,
  allowedKeys?: Set<string>,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    problem(source, path, "must be an object")
  }
  const record = value as Record<string, unknown>
  if (allowedKeys) {
    for (const key of Object.keys(record)) {
      if (!allowedKeys.has(key)) problem(source, key, "is not a known field")
    }
  }
  return record
}

function string(
  value: unknown,
  source: string,
  path: string,
  id = false,
): string {
  if (typeof value !== "string" || value.length === 0) {
    problem(source, path, "must be a non-empty string")
  }
  if (id && !/^[a-z][a-z0-9-]*$/.test(value)) {
    problem(source, path, "must be a lower-case kebab-case id")
  }
  return value
}

function strings(
  value: unknown,
  source: string,
  path: string,
  validate: (item: string, itemPath: string) => void,
): string[] {
  if (!Array.isArray(value)) problem(source, path, "must be an array")
  const result = value.map((item, index) => {
    const itemPath = `${path}[${index}]`
    const text = string(item, source, itemPath)
    validate(text, itemPath)
    return text
  })
  if (new Set(result).size !== result.length) {
    problem(source, path, "must not contain duplicates")
  }
  return result
}

/** Validates one parsed `rocky-plugin.json` before any contribution is used. */
export function validatePluginManifest(
  input: unknown,
  source = "rocky-plugin.json",
): PluginManifest {
  const manifest = object(input, source, "manifest", MANIFEST_KEYS)
  const id = string(manifest.id, source, "id", true)
  const name = string(manifest.name, source, "name")
  const version = string(manifest.version, source, "version")
  if (
    !Number.isInteger(manifest.apiVersion) ||
    (manifest.apiVersion as number) < 1
  ) {
    problem(source, "apiVersion", "must be a positive integer")
  }
  const platforms = strings(
    manifest.platforms,
    source,
    "platforms",
    (item, path) => {
      if (!PLATFORMS.includes(item as PluginPlatform)) {
        problem(source, path, `must be one of ${PLATFORMS.join(", ")}`)
      }
    },
  ) as PluginPlatform[]
  if (platforms.length === 0) problem(source, "platforms", "must not be empty")
  const tier = string(manifest.tier, source, "tier")
  if (!TIERS.includes(tier as PluginTier)) {
    problem(source, "tier", `must be one of ${TIERS.join(", ")}`)
  }
  const permissions = strings(
    manifest.permissions,
    source,
    "permissions",
    (item, path) => {
      if (
        !["vault:read", "vault:write", "clipboard", "open-external"].includes(
          item,
        ) &&
        !/^network:.+/.test(item)
      ) {
        problem(source, path, `has unsupported permission "${item}"`)
      }
    },
  )
  const contributes = object(
    manifest.contributes,
    source,
    "contributes",
    CONTRIBUTION_KEYS,
  )
  if (!Array.isArray(contributes.documentTypes)) {
    problem(source, "contributes.documentTypes", "must be an array")
  }
  const documentTypes = contributes.documentTypes.map((contribution, index) => {
    const path = `contributes.documentTypes[${index}]`
    const documentType = object(contribution, source, path, DOCUMENT_TYPE_KEYS)
    const documentId = string(documentType.id, source, `${path}.id`, true)
    const documentName = string(documentType.name, source, `${path}.name`)
    const extensions = strings(
      documentType.extensions,
      source,
      `${path}.extensions`,
      (extension, extensionPath) => {
        if (!/^\.[^./]+$/.test(extension)) {
          problem(source, extensionPath, "must have a leading dot and no slash")
        }
      },
    ).map((extension) => extension.toLowerCase())
    if (extensions.length === 0) {
      problem(source, `${path}.extensions`, "must not be empty")
    }
    if (typeof documentType.note !== "boolean") {
      problem(source, `${path}.note`, "must be a boolean")
    }
    const view = string(documentType.view, source, `${path}.view`)
    return {
      id: documentId,
      name: documentName,
      extensions,
      note: documentType.note,
      view,
    }
  })
  for (const key of ["tools", "commands", "keybindings", "settings"] as const) {
    const contribution = contributes[key]
    if (contribution === undefined) continue
    if (!Array.isArray(contribution)) {
      problem(source, `contributes.${key}`, "must be an array")
    }
    contribution.forEach((item, index) =>
      object(item, source, `contributes.${key}[${index}]`),
    )
  }
  return {
    id,
    name,
    version,
    apiVersion: manifest.apiVersion as number,
    platforms,
    tier: tier as PluginTier,
    permissions,
    contributes: {
      documentTypes,
      ...(contributes.tools !== undefined
        ? { tools: contributes.tools as Record<string, unknown>[] }
        : {}),
      ...(contributes.commands !== undefined
        ? { commands: contributes.commands as Record<string, unknown>[] }
        : {}),
      ...(contributes.keybindings !== undefined
        ? { keybindings: contributes.keybindings as Record<string, unknown>[] }
        : {}),
      ...(contributes.settings !== undefined
        ? { settings: contributes.settings as Record<string, unknown>[] }
        : {}),
    },
  }
}

/** Parses and validates manifest text, with errors suitable for the UI. */
export function parsePluginManifest(
  text: string,
  source = "rocky-plugin.json",
): PluginManifest {
  let input: unknown
  try {
    input = JSON.parse(text)
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`${source}: invalid JSON: ${detail}`, { cause })
  }
  return validatePluginManifest(input, source)
}

/** The built-ins, validated before their contributions can be registered. */
export const BUILT_IN_PLUGINS: readonly PluginManifest[] = [
  validatePluginManifest(imageManifest),
  validatePluginManifest(codeManifest),
  validatePluginManifest(markdownManifest),
]

/** Whether a plugin is on in this vault, including the default for old settings. */
export function pluginEnabled(
  enabledPlugins: readonly string[] | undefined,
  pluginId: string,
): boolean {
  return (enabledPlugins ?? DEFAULT_ENABLED_PLUGINS).includes(pluginId)
}

/** Finds the registered document type for a vault path, if there is one. */
export function documentTypeAt(
  plugins: readonly PluginManifest[],
  path: string,
): RegisteredDocumentType | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  for (const plugin of plugins) {
    for (const documentType of plugin.contributes.documentTypes) {
      if (
        documentType.extensions.some((extension) => {
          const stem = name.endsWith(extension)
            ? name.slice(0, -extension.length)
            : ""
          return stem.length > 0
        })
      ) {
        return { ...documentType, pluginId: plugin.id }
      }
    }
  }
  return undefined
}
