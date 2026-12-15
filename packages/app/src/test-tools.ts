import { BUILT_IN_PLUGINS } from "./plugins.ts"
import { buildRegistry } from "./registry.ts"

/** The tools Rocky's own plugins register in a vault with default plugins. */
export const TOOLS = buildRegistry(BUILT_IN_PLUGINS, undefined).tools
