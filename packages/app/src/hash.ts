/** Tells contents apart, in place of them in a key: they may be large. */
export function hashOf(content: Uint8Array | string): string {
  let [one, two] = [0x9e3779b1, 0x5f356495]
  const add = (part: number) => {
    one = Math.imul(one ^ part, 0x01000193)
    two = Math.imul(two + part, 0x85ebca6b) ^ (two >>> 13)
  }
  if (typeof content === "string")
    for (let at = 0; at < content.length; at++) add(content.charCodeAt(at))
  else for (const byte of content) add(byte)
  return `${content.length}-${one >>> 0}-${two >>> 0}`
}
