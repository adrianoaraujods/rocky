/** Downloads `bytes` as a file named `name`, as a browser does. */
export function download(name: string, bytes: Uint8Array, type: string): void {
  // A copy on a plain ArrayBuffer: a worker's bytes may be a view of shared or
  // WASM memory, which `Blob` does not take.
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
