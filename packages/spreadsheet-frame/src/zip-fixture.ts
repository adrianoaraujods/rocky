/** Zip archives for tests: the files of an `.xlsx` as text, to look at and change. */

export async function unzip(
  bytes: Uint8Array,
): Promise<Record<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const files: Record<string, string> = {}
  let end = bytes.length - 22
  while (view.getUint32(end, true) !== 0x06054b50) end--
  let entry = view.getUint32(end + 16, true)
  for (let count = view.getUint16(end + 10, true); count > 0; count--) {
    const nameLength = view.getUint16(entry + 28, true)
    const name = new TextDecoder().decode(
      bytes.subarray(entry + 46, entry + 46 + nameLength),
    )
    const local = view.getUint32(entry + 42, true)
    const start =
      local +
      30 +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true)
    const data = bytes.slice(start, start + view.getUint32(entry + 20, true))
    const stored = view.getUint16(entry + 10, true) === 0
    files[name] = await (stored
      ? new Response(data)
      : new Response(
          new Blob([data])
            .stream()
            .pipeThrough(new DecompressionStream("deflate-raw")),
        )
    ).text()
    entry +=
      46 +
      nameLength +
      view.getUint16(entry + 30, true) +
      view.getUint16(entry + 32, true)
  }
  return files
}

/** An archive of `files`, not compressed and without checksums. */
export function zip(files: Record<string, string>): Uint8Array {
  const parts: Uint8Array[] = []
  const list: Uint8Array[] = []
  let offset = 0
  for (const [path, text] of Object.entries(files)) {
    const [name, data] = [path, text].map((part) =>
      new TextEncoder().encode(part),
    ) as [Uint8Array, Uint8Array]
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint32(18, data.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, name.length, true)
    parts.push(new Uint8Array(local.buffer), name, data)
    const entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint32(20, data.length, true)
    entry.setUint32(24, data.length, true)
    entry.setUint16(28, name.length, true)
    entry.setUint32(42, offset, true)
    list.push(new Uint8Array(entry.buffer), name)
    offset += 30 + name.length + data.length
  }
  const size = list.reduce((sum, part) => sum + part.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, Object.keys(files).length, true)
  end.setUint16(10, Object.keys(files).length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  const all = [...parts, ...list, new Uint8Array(end.buffer)]
  const bytes = new Uint8Array(offset + size + 22)
  let at = 0
  for (const part of all) {
    bytes.set(part, at)
    at += part.length
  }
  return bytes
}
