import { invoke } from "@tauri-apps/api/core"

/**
 * Every font file of an installed font family, read by the shell
 * (`system_font_family` in src-tauri/src/commands.rs). An empty list when
 * the system has no such family.
 */
export async function readSystemFontFamily(
  family: string,
): Promise<Uint8Array[]> {
  const packed = await invoke<ArrayBuffer>("system_font_family", { family })
  return unpack(packed)
}

/** Reads a `u32` file count, then each file as a `u32` length and bytes. */
function unpack(packed: ArrayBuffer): Uint8Array[] {
  const view = new DataView(packed)
  const files: Uint8Array[] = []
  let offset = 4
  for (let count = view.getUint32(0, true); count > 0; count--) {
    const length = view.getUint32(offset, true)
    offset += 4
    // Copied out, so each file travels to the engine's worker on its own.
    files.push(new Uint8Array(packed.slice(offset, offset + length)))
    offset += length
  }
  return files
}
