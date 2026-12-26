import type { NoteProperties, Property } from "@rocky/client"

/** `read` with the edited `properties`, before they are in the text. */
export function withProperties(
  read: NoteProperties,
  properties: Property[],
): NoteProperties {
  const title = properties.find((property) => property.key === "title")?.value
  return {
    ...read,
    properties,
    title: typeof title === "string" ? title : null,
  }
}

/**
 * Keeps the properties of an edit that could not be written, which only the
 * panel has: it goes on showing them, so the next edit builds on them, until
 * one is written or they are dropped.
 */
export class KeptProperties {
  private inText: string | undefined
  private kept: Property[] | undefined

  /** What the panel shows once `read` was read from the text. */
  shown(read: NoteProperties): NoteProperties {
    const before = this.inText
    this.inText = JSON.stringify(read.properties)
    // Written by hand in the text since: that is newer.
    if (this.inText !== before) this.kept = undefined
    return this.kept ? withProperties(read, this.kept) : read
  }

  keep(properties: Property[]) {
    this.kept = properties
  }

  drop() {
    this.kept = undefined
  }
}
