/** `bytes` as base64 text: how the JSON transports carry a file's bytes. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ""
  // In slices, so a large file does not overflow the argument list.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }
  return btoa(binary)
}
