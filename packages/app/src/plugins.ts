import codeManifest from "./plugins/code/rocky-plugin.json"
import coreManifest from "./plugins/core/rocky-plugin.json"
import excalidrawManifest from "./plugins/excalidraw/rocky-plugin.json"
import imageManifest from "./plugins/image/rocky-plugin.json"
import markdownManifest from "./plugins/markdown/rocky-plugin.json"
import pdfManifest from "./plugins/pdf/rocky-plugin.json"
import spreadsheetManifest from "./plugins/spreadsheet/rocky-plugin.json"
import templatesManifest from "./plugins/templates/rocky-plugin.json" with {
  type: "json",
}
import templateScriptsManifest from "./plugins/template-scripts/rocky-plugin.json" with {
  type: "json",
}
import terminalManifest from "./plugins/terminal/rocky-plugin.json"
import webPageManifest from "./plugins/web-page/rocky-plugin.json"
import {
  isShortcut,
  SHORTCUT_SCOPES,
  type ShortcutScope,
} from "./shortcut-keys.ts"

/** The plugin API version this version of Rocky implements. */
export const PLUGIN_API_VERSION = 1

/**
 * Rocky's own plugin: the tools, commands, keybindings and settings every
 * vault has. It is always on and is not listed among the switchable plugins.
 */
export const CORE_PLUGIN_ID = "core"

/** The built-in plugin whose commands open terminals (issue #99). */
export const TERMINAL_PLUGIN_ID = "terminal"
/** The built-in plugin whose tabs show web pages (issue #101, desktop only). */
export const WEB_PAGE_PLUGIN_ID = "web-page"

/** Plugins enabled when a vault has no `enabledPlugins` setting yet. */
export const DEFAULT_ENABLED_PLUGINS = [
  "image",
  "code",
  "pdf",
  "templates",
] as const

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
  /**
   * Present when the user can make new files of this type, with its first
   * extension: what they hold, and the name of a built-in icon. Note types can
   * always be made, and have no text: the core writes new notes.
   */
  create?: { text?: string; icon?: string }
}

/** The window edges a tool's permanent instance can start on (ADR-0028). */
export type PluginEdge = "left" | "right" | "top" | "bottom"

/**
 * A tool: a panel of content with a permanent instance on its default edge
 * (ADR-0028). It reuses a built-in `view` (ADR-0029, declarative tier).
 */
export type PluginTool = {
  id: string
  name: string
  /** The name of a built-in icon; unknown names fall back to a default. */
  icon?: string
  defaultEdge: PluginEdge
  /** The built-in view the tool shows. */
  view: string
  /** Present when the tool can open extra instances; `title` names the command. */
  extra?: { title: string }
}

/** A palette command. It runs the built-in command named by `runs`. */
export type PluginCommand = {
  id: string
  title: string
  description?: string
  keywords?: string[]
  /** The built-in command this one runs; defaults to the command's own id. */
  runs?: string
}

/**
 * A key combination for a command, written `Mod+Shift+Alt+key`, where `Mod`
 * is Ctrl (only Cmd on macOS). Alt alone is enough, and a function key needs
 * neither. `editor` and `tree` keys are heard by the note editor and the file
 * tree, not by the app-wide listener; only the tree's can be Delete.
 */
export type PluginKeybinding = {
  command: string
  key: string
  scope?: ShortcutScope
  /** Where the key counts, when not on all of the plugin's platforms. */
  platforms?: PluginPlatform[]
}

type SettingBase = { key: string; title: string }

/** A setting kept in the vault's `settings.json` under `key`. */
export type PluginSetting =
  | (SettingBase & { type: "boolean"; default: boolean })
  /** One line of text, which is `default` when the user leaves it blank. */
  | (SettingBase & { type: "text"; default: string })
  | (SettingBase & {
      type: "choice"
      default: string
      options: {
        value: string
        label: string
        /** The id of a plugin that must be on for this option to be offered. */
        requires?: string
      }[]
    })

export type PluginManifest = {
  id: string
  name: string
  version: string
  apiVersion: number
  platforms: PluginPlatform[]
  tier: PluginTier
  /**
   * The page a `sandboxed-ui` plugin shows in its frame, relative to the
   * plugin's folder; `index.html` when absent (ADR-0029).
   */
  entry?: string
  permissions: string[]
  contributes: {
    documentTypes: PluginDocumentType[]
    tools?: PluginTool[]
    commands?: PluginCommand[]
    keybindings?: PluginKeybinding[]
    settings?: PluginSetting[]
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
  "entry",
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
const DOCUMENT_TYPE_KEYS = new Set([
  "id",
  "name",
  "extensions",
  "note",
  "view",
  "create",
])
const EDGES: readonly PluginEdge[] = ["left", "right", "top", "bottom"]
const TOOL_KEYS = new Set([
  "id",
  "name",
  "icon",
  "defaultEdge",
  "view",
  "extra",
])
const COMMAND_KEYS = new Set(["id", "title", "description", "keywords", "runs"])
const KEYBINDING_KEYS = new Set(["command", "key", "scope", "platforms"])
const SETTING_KEYS = new Set(["key", "type", "title", "default", "options"])
/** The one view a `sandboxed-ui` plugin's tools and document types show. */
export const FRAME_VIEW = "frame"
/** A `network:` permission's hosts: comma-separated, `*.` wildcards, ports. */
const NETWORK_HOST_PATTERN =
  /^(?:\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/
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

function platformList(
  value: unknown,
  source: string,
  path: string,
): PluginPlatform[] {
  const platforms = strings(value, source, path, (item, itemPath) => {
    if (!PLATFORMS.includes(item as PluginPlatform)) {
      problem(source, itemPath, `must be one of ${PLATFORMS.join(", ")}`)
    }
  }) as PluginPlatform[]
  if (platforms.length === 0) problem(source, path, "must not be empty")
  return platforms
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
  const platforms = platformList(manifest.platforms, source, "platforms")
  const tier = string(manifest.tier, source, "tier")
  if (!TIERS.includes(tier as PluginTier)) {
    problem(source, "tier", `must be one of ${TIERS.join(", ")}`)
  }
  const permissions = strings(
    manifest.permissions,
    source,
    "permissions",
    (item, path) => {
      const hosts = item.startsWith("network:") ? item.slice(8) : undefined
      if (hosts !== undefined) {
        if (
          !hosts.split(",").every((host) => NETWORK_HOST_PATTERN.test(host))
        ) {
          problem(
            source,
            path,
            `must list hosts such as "network:api.example.com,*.cdn.example.com"`,
          )
        }
      } else if (
        ![
          "vault:read",
          "vault:write",
          "clipboard",
          "open-external",
          "link-picker",
        ].includes(item)
      ) {
        problem(source, path, `has unsupported permission "${item}"`)
      }
    },
  )
  let entry: string | undefined
  if (manifest.entry !== undefined) {
    if (tier !== "sandboxed-ui") {
      problem(source, "entry", "is only for the sandboxed-ui tier")
    }
    entry = string(manifest.entry, source, "entry")
    if (
      entry.startsWith("/") ||
      entry.includes("\\") ||
      entry.split("/").some((part) => ["", ".", ".."].includes(part))
    ) {
      problem(source, "entry", "must be a path inside the plugin folder")
    }
  }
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
    let create: PluginDocumentType["create"]
    if (documentType.create !== undefined) {
      const { text, icon } = object(
        documentType.create,
        source,
        `${path}.create`,
        new Set(["text", "icon"]),
      )
      if (documentType.note && text !== undefined) {
        problem(source, `${path}.create.text`, "is not for notes")
      }
      if (!documentType.note && typeof text !== "string") {
        problem(source, `${path}.create.text`, "must be a string")
      }
      create = {
        ...(typeof text === "string" ? { text } : {}),
        ...(icon !== undefined
          ? { icon: string(icon, source, `${path}.create.icon`) }
          : {}),
      }
    }
    return {
      id: documentId,
      name: documentName,
      extensions,
      note: documentType.note,
      view,
      ...(create ? { create } : {}),
    }
  })
  const tools = optionalArray(contributes.tools, source, "tools")?.map(
    (item, index): PluginTool => {
      const path = `contributes.tools[${index}]`
      const tool = object(item, source, path, TOOL_KEYS)
      const defaultEdge = string(
        tool.defaultEdge,
        source,
        `${path}.defaultEdge`,
      )
      if (!EDGES.includes(defaultEdge as PluginEdge)) {
        problem(
          source,
          `${path}.defaultEdge`,
          `must be one of ${EDGES.join(", ")}`,
        )
      }
      let extra: PluginTool["extra"]
      if (tool.extra !== undefined) {
        const extraObject = object(
          tool.extra,
          source,
          `${path}.extra`,
          new Set(["title"]),
        )
        extra = {
          title: string(extraObject.title, source, `${path}.extra.title`),
        }
      }
      return {
        id: string(tool.id, source, `${path}.id`, true),
        name: string(tool.name, source, `${path}.name`),
        ...(tool.icon !== undefined
          ? { icon: string(tool.icon, source, `${path}.icon`) }
          : {}),
        defaultEdge: defaultEdge as PluginEdge,
        view: string(tool.view, source, `${path}.view`),
        ...(extra ? { extra } : {}),
      }
    },
  )
  const commands = optionalArray(contributes.commands, source, "commands")?.map(
    (item, index): PluginCommand => {
      const path = `contributes.commands[${index}]`
      const command = object(item, source, path, COMMAND_KEYS)
      return {
        id: string(command.id, source, `${path}.id`),
        title: string(command.title, source, `${path}.title`),
        ...(command.description !== undefined
          ? {
              description: string(
                command.description,
                source,
                `${path}.description`,
              ),
            }
          : {}),
        ...(command.keywords !== undefined
          ? {
              keywords: strings(
                command.keywords,
                source,
                `${path}.keywords`,
                () => {},
              ),
            }
          : {}),
        ...(command.runs !== undefined
          ? { runs: string(command.runs, source, `${path}.runs`) }
          : {}),
      }
    },
  )
  const keybindings = optionalArray(
    contributes.keybindings,
    source,
    "keybindings",
  )?.map((item, index): PluginKeybinding => {
    const path = `contributes.keybindings[${index}]`
    const keybinding = object(item, source, path, KEYBINDING_KEYS)
    const key = string(keybinding.key, source, `${path}.key`)
    const scope = keybinding.scope as ShortcutScope | undefined
    if (scope !== undefined && !SHORTCUT_SCOPES.includes(scope)) {
      problem(
        source,
        `${path}.scope`,
        `must be one of ${SHORTCUT_SCOPES.join(", ")}`,
      )
    }
    if (!isShortcut(key, scope)) {
      problem(
        source,
        `${path}.key`,
        "must look like Mod+Shift+Alt+key, with Mod or Alt unless it is a function key",
      )
    }
    return {
      command: string(keybinding.command, source, `${path}.command`),
      key,
      ...(scope !== undefined ? { scope } : {}),
      ...(keybinding.platforms !== undefined
        ? {
            platforms: platformList(
              keybinding.platforms,
              source,
              `${path}.platforms`,
            ),
          }
        : {}),
    }
  })
  const settings = optionalArray(contributes.settings, source, "settings")?.map(
    (item, index): PluginSetting => {
      const path = `contributes.settings[${index}]`
      const setting = object(item, source, path, SETTING_KEYS)
      const key = string(setting.key, source, `${path}.key`)
      if (id !== CORE_PLUGIN_ID && !key.startsWith(`${id}.`)) {
        problem(source, `${path}.key`, `must start with "${id}."`)
      }
      const title = string(setting.title, source, `${path}.title`)
      const type = string(setting.type, source, `${path}.type`)
      if (type === "boolean") {
        if (typeof setting.default !== "boolean") {
          problem(source, `${path}.default`, "must be a boolean")
        }
        return { key, title, type, default: setting.default }
      }
      if (type === "text") {
        const fallback = string(setting.default, source, `${path}.default`)
        return { key, title, type, default: fallback }
      }
      if (type !== "choice") {
        problem(source, `${path}.type`, "must be one of boolean, text, choice")
      }
      if (!Array.isArray(setting.options) || setting.options.length === 0) {
        problem(source, `${path}.options`, "must be a non-empty array")
      }
      const options = setting.options.map((option, optionIndex) => {
        const optionPath = `${path}.options[${optionIndex}]`
        const record = object(
          option,
          source,
          optionPath,
          new Set(["value", "label", "requires"]),
        )
        return {
          value: string(record.value, source, `${optionPath}.value`),
          label: string(record.label, source, `${optionPath}.label`),
          ...(record.requires !== undefined
            ? {
                requires: string(
                  record.requires,
                  source,
                  `${optionPath}.requires`,
                ),
              }
            : {}),
        }
      })
      const fallback = string(setting.default, source, `${path}.default`)
      if (!options.some((option) => option.value === fallback)) {
        problem(source, `${path}.default`, "must be one of the options")
      }
      return { key, title, type, default: fallback, options }
    },
  )
  checkTier(source, tier as PluginTier, {
    documentTypes,
    tools,
    commands,
    keybindings,
    settings,
  })
  return {
    id,
    name,
    version,
    apiVersion: manifest.apiVersion as number,
    platforms,
    tier: tier as PluginTier,
    ...(entry !== undefined ? { entry } : {}),
    permissions,
    contributes: {
      documentTypes,
      ...(tools ? { tools } : {}),
      ...(commands ? { commands } : {}),
      ...(keybindings ? { keybindings } : {}),
      ...(settings ? { settings } : {}),
    },
  }
}

/**
 * What each tier may contribute (ADR-0029): `data` plugins carry files only,
 * `frame` is the view of a `sandboxed-ui` plugin and of no other tier, and a
 * `sandboxed-ui` plugin shows nothing but its frame.
 */
function checkTier(
  source: string,
  tier: PluginTier,
  contributions: {
    documentTypes: PluginDocumentType[]
    tools?: PluginTool[]
    commands?: PluginCommand[]
    keybindings?: PluginKeybinding[]
    settings?: PluginSetting[]
  },
) {
  if (tier === "data") {
    for (const [key, items] of Object.entries(contributions)) {
      if (items && items.length > 0) {
        problem(
          source,
          `contributes.${key}`,
          `a data plugin cannot contribute ${key.replace(/([A-Z])/g, " $1").toLowerCase()}`,
        )
      }
    }
  }
  const views: { path: string; view: string }[] = [
    ...contributions.documentTypes.map((item, index) => ({
      path: `contributes.documentTypes[${index}].view`,
      view: item.view,
    })),
    ...(contributions.tools ?? []).map((item, index) => ({
      path: `contributes.tools[${index}].view`,
      view: item.view,
    })),
  ]
  for (const { path, view } of views) {
    if (tier === "sandboxed-ui" && view !== FRAME_VIEW) {
      problem(
        source,
        path,
        `a sandboxed-ui plugin shows its own view "${FRAME_VIEW}", not "${view}"`,
      )
    }
    if (tier !== "sandboxed-ui" && view === FRAME_VIEW) {
      problem(source, path, `view "${FRAME_VIEW}" needs the sandboxed-ui tier`)
    }
  }
}

function optionalArray(
  value: unknown,
  source: string,
  key: string,
): unknown[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    problem(source, `contributes.${key}`, "must be an array")
  }
  return value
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
  validatePluginManifest(coreManifest),
  validatePluginManifest(imageManifest),
  validatePluginManifest(codeManifest),
  validatePluginManifest(pdfManifest),
  validatePluginManifest(markdownManifest),
  validatePluginManifest(excalidrawManifest),
  validatePluginManifest(spreadsheetManifest),
  validatePluginManifest(templatesManifest),
  validatePluginManifest(templateScriptsManifest),
  validatePluginManifest(terminalManifest),
  validatePluginManifest(webPageManifest),
]

/** Whether a plugin is on in this vault, including the default for old settings. */
export function pluginEnabled(
  enabledPlugins: readonly string[] | undefined,
  pluginId: string,
): boolean {
  return (
    pluginId === CORE_PLUGIN_ID ||
    (enabledPlugins ?? DEFAULT_ENABLED_PLUGINS).includes(pluginId)
  )
}

/** `plugin` with only the keys that count on `platform`. */
export function withKeysOf(
  plugin: PluginManifest,
  platform: PluginPlatform,
): PluginManifest {
  const { contributes } = plugin
  const { keybindings } = contributes
  if (!keybindings?.some(({ platforms }) => platforms)) return plugin
  return {
    ...plugin,
    contributes: {
      ...contributes,
      keybindings: keybindings.filter(
        ({ platforms }) => platforms?.includes(platform) ?? true,
      ),
    },
  }
}

/** Whether a plugin can be turned on, or why it cannot. */
export type PluginAvailability = { ok: true } | { ok: false; reason: string }

/**
 * Whether Rocky can turn `plugin` on here: its plugin API version and its
 * platforms must match, and the `trusted-worker` tier is named but not built
 * (ADR-0029). A plugin that fails is still listed, with the reason.
 */
export function pluginAvailability(
  plugin: PluginManifest,
  platform: PluginPlatform,
): PluginAvailability {
  if (plugin.apiVersion !== PLUGIN_API_VERSION) {
    return {
      ok: false,
      reason: `It needs Rocky plugin API version ${plugin.apiVersion}; this Rocky has version ${PLUGIN_API_VERSION}.`,
    }
  }
  if (!plugin.platforms.includes(platform)) {
    return {
      ok: false,
      reason: `It runs on ${plugin.platforms.join(", ")}, not on ${platform}.`,
    }
  }
  if (plugin.tier === "trusted-worker") {
    return {
      ok: false,
      reason: "The trusted-worker tier is not supported yet.",
    }
  }
  return { ok: true }
}

/**
 * Finds the registered document type for a vault path, if there is one. With
 * `isEnabled`, a plugin that is off does not claim its extensions, so the next
 * plugin that handles one does.
 */
export function documentTypeAt(
  plugins: readonly PluginManifest[],
  path: string,
  isEnabled?: (pluginId: string) => boolean,
): RegisteredDocumentType | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  for (const plugin of plugins) {
    if (isEnabled && !isEnabled(plugin.id)) continue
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
