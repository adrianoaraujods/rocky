/**
 * Read-write access to folders picked with the File System Access API
 * (Chromium). Browsers forget a grant when the page closes, so a recent
 * picked vault asks again; asking needs a user click, so only the page can.
 */

/** The File System Access methods TypeScript's DOM types lack. */
type Permissions = {
  queryPermission(descriptor: { mode: "readwrite" }): Promise<PermissionState>
  requestPermission(descriptor: { mode: "readwrite" }): Promise<PermissionState>
}

/** The picker itself, on `window` in Chromium only. */
type ShowDirectoryPicker = (options: {
  id?: string
  mode: "readwrite"
}) => Promise<FileSystemDirectoryHandle>

/** Whether Rocky may read and write `handle` without asking. */
export async function hasAccess(
  handle: FileSystemDirectoryHandle,
): Promise<boolean> {
  const permissions = handle as unknown as Permissions
  return (
    (await permissions.queryPermission({ mode: "readwrite" })) === "granted"
  )
}

/**
 * Whether Rocky may read and write `handle`, asking the user when the
 * browser no longer remembers. Call it from a click.
 */
export async function requestAccess(
  handle: FileSystemDirectoryHandle,
): Promise<boolean> {
  if (await hasAccess(handle)) return true
  const permissions = handle as unknown as Permissions
  return (
    (await permissions.requestPermission({ mode: "readwrite" })) === "granted"
  )
}

/** The browser's folder picker, or undefined where there is none (Firefox). */
export function folderPicker(): ShowDirectoryPicker | undefined {
  const picker = (globalThis as { showDirectoryPicker?: ShowDirectoryPicker })
    .showDirectoryPicker
  return typeof picker === "function" ? picker.bind(globalThis) : undefined
}
