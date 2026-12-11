/**
 * A minimal zip writer: entries are stored, not deflated, which every unzip
 * tool reads. Notes are small text and a vault's binary files are usually
 * compressed already, so storing keeps the export honest and this code short.
 */

/** One entry of a zip: a file's bytes, or null for a folder. */
export type ZipEntry = { path: string; bytes: Uint8Array | null }

/** The CRC-32 table every zip entry carries, computed once. */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value
  for (let bit = 0; bit < 8; bit++)
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  return crc >>> 0
})

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** The current moment as the two DOS stamps a zip header carries. */
function dosStamp(): { time: number; date: number } {
  const now = new Date()
  return {
    time:
      (now.getHours() << 11) |
      (now.getMinutes() << 5) |
      (now.getSeconds() >> 1),
    date:
      ((now.getFullYear() - 1980) << 9) |
      ((now.getMonth() + 1) << 5) |
      now.getDate(),
  }
}

/** Pushes little-endian numbers and whole arrays into the zip's bytes. */
class ZipWriter {
  private parts: Uint8Array[] = []
  size = 0

  push(...parts: Uint8Array[]): void {
    for (const part of parts) {
      this.parts.push(part)
      this.size += part.length
    }
  }

  u16(value: number): void {
    const bytes = new Uint8Array(2)
    new DataView(bytes.buffer).setUint16(0, value, true)
    this.push(bytes)
  }

  u32(value: number): void {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setUint32(0, value, true)
    this.push(bytes)
  }

  /** The zip's bytes, once every part has been pushed. */
  done(): Uint8Array {
    const zip = new Uint8Array(this.size)
    let at = 0
    for (const part of this.parts) {
      zip.set(part, at)
      at += part.length
    }
    return zip
  }
}

/** A local file header: the entry's name, size, CRC and place in the zip. */
function localHeader(
  zip: ZipWriter,
  name: Uint8Array,
  size: number,
  crc: number,
  time: number,
  date: number,
): void {
  zip.u32(0x04034b50) // signature: PK\u0003\u0004
  zip.u16(20) // version needed
  zip.u16(0x0800) // flags: the name is UTF-8
  zip.u16(0) // method: stored
  zip.u16(time)
  zip.u16(date)
  zip.u32(crc)
  zip.u32(size)
  zip.u32(size)
  zip.u16(name.length)
  zip.u16(0) // no extra field
  zip.push(name) // the name follows the header
}

/** A central directory header: one entry's record in the zip's index. */
function centralHeader(
  zip: ZipWriter,
  name: Uint8Array,
  size: number,
  crc: number,
  time: number,
  date: number,
  offset: number,
): void {
  zip.u32(0x02014b50) // signature: PK\u0001\u0002
  zip.u16(0x0314) // version made by: Unix, 2.0
  zip.u16(20) // version needed
  zip.u16(0x0800) // flags: the name is UTF-8
  zip.u16(0) // method: stored
  zip.u16(time)
  zip.u16(date)
  zip.u32(crc)
  zip.u32(size)
  zip.u32(size)
  zip.u16(name.length)
  zip.u16(0) // no extra field
  zip.u16(0) // no comment
  zip.u16(0) // started on disk 0
  zip.u16(0) // internal attributes
  zip.u32(0) // external attributes
  zip.u32(offset)
  zip.push(name)
}

/** The zip holding `entries`; a folder entry (null bytes) keeps its folders. */
export function buildZip(entries: ZipEntry[]): Uint8Array {
  const zip = new ZipWriter()
  const encoder = new TextEncoder()
  const { time, date } = dosStamp()
  const names = entries.map((entry) =>
    encoder.encode(entry.bytes === null ? `${entry.path}/` : entry.path),
  )
  // Each entry's place in the zip, for the central directory to point at.
  const offsets: number[] = []
  entries.forEach((entry, index) => {
    offsets.push(zip.size)
    localHeader(
      zip,
      names[index],
      entry.bytes?.length ?? 0,
      entry.bytes === null ? 0 : crc32(entry.bytes),
      time,
      date,
    )
    if (entry.bytes !== null) zip.push(entry.bytes)
  })
  const centralAt = zip.size
  entries.forEach((entry, index) =>
    centralHeader(
      zip,
      names[index],
      entry.bytes?.length ?? 0,
      entry.bytes === null ? 0 : crc32(entry.bytes),
      time,
      date,
      offsets[index],
    ),
  )
  zip.u32(0x06054b50) // signature: PK\u0005\u0006
  zip.u16(0) // this disk
  zip.u16(0) // disk with the central directory
  zip.u16(entries.length) // entries on this disk
  zip.u16(entries.length) // total entries
  zip.u32(zip.size - centralAt) // central directory size
  zip.u32(centralAt) // central directory offset
  zip.u16(0) // no comment
  return zip.done()
}
