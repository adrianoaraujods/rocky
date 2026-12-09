/**
 * `@rocky/client`: the core client interface the UI uses to reach a vault
 * (ADR-0016). Shells pick a transport: web apps get the Worker transport
 * from `@rocky/client/web`.
 */
export type { Port } from "./protocol.ts"
export { createWorkerClient } from "./worker-client.ts"
export {
  type Client,
  ClientError,
  type ClientErrorCode,
  type NoteProperties,
  type Property,
  type PropertyValue,
  RESERVED_PROPERTIES,
  type TreeNode,
  type VaultRef,
} from "./types.ts"
