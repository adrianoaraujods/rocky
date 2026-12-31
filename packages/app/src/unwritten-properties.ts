import type {
  Client,
  NoteProperties,
  Property,
  PropertyValue,
} from "@rocky/client"

import { withChanges } from "./frame-file.ts"
import { type PropertyMove, withMoves } from "./property-moves.ts"

/** An edit made in the panel; one without a value removes the property. */
type Edit = {
  value: PropertyValue | undefined
  /** The value the text had, as JSON, "" for none; set as it is first written. */
  replaces?: string
  /** Whether it could not be written. */
  refused?: boolean
}

/** The change to make to a note's text. */
export type WrittenProperties = {
  before: string
  after: string
  /** Why the moves are not in it, when they were refused. */
  refused?: unknown
}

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
 * The edits of a note's properties that are not in its text yet: those being
 * written, and those that were refused, which are tried again with the next
 * one. A move that is refused is given up instead, as nothing typed is lost
 * with it. The text can be typed in meanwhile.
 */
export class UnwrittenProperties {
  private readonly documentType: string | undefined
  // Replaced, never changed: another map says that the edits did.
  private edits: ReadonlyMap<string, Edit> = new Map()
  private moves: readonly PropertyMove[] = []
  private latest = 0
  private last: { text: string; read: NoteProperties } | undefined

  constructor(documentType?: string) {
    this.documentType = documentType
  }

  /** What the panel shows once `read` was read from the note's `text`. */
  shown(text: string, read: NoteProperties): NoteProperties {
    this.last = { text, read }
    this.dropOlder(read)
    return this.edits.size > 0 || this.moves.length > 0
      ? withProperties(read, this.over(read))
      : read
  }

  /** What the panel shows of the text last read, as edits are given up. */
  again(): NoteProperties | undefined {
    return this.last && this.shown(this.last.text, this.last.read)
  }

  /**
   * Makes an edit, and writes it and those before it into the text that `now`
   * gives, or into the newer one that has by then. Gives the change to make to
   * it at once, or nothing when a later edit does this one too, or the note is
   * gone. Fails when the edits are refused.
   */
  write(
    client: Pick<Client, "readProperties" | "writeProperties">,
    now: () => string | undefined,
    key: string,
    value: PropertyValue | undefined,
  ): Promise<WrittenProperties | undefined> {
    this.edits = new Map(this.edits).set(key, { value })
    return this.writeAll(client, now)
  }

  /** Moves a property, as `write` makes an edit. */
  move(
    client: Pick<Client, "readProperties" | "writeProperties">,
    now: () => string | undefined,
    move: PropertyMove,
  ): Promise<WrittenProperties | undefined> {
    this.moves = [...this.moves, move]
    return this.writeAll(client, now)
  }

  private async writeAll(
    client: Pick<Client, "readProperties" | "writeProperties">,
    now: () => string | undefined,
  ): Promise<WrittenProperties | undefined> {
    const request = ++this.latest
    let refused: { refused: unknown } | undefined
    for (;;) {
      const before = now()
      if (before === undefined) return undefined
      let edits = this.edits
      const { moves } = this
      let after: string
      try {
        const read =
          this.last?.text === before
            ? this.last.read
            : await client.readProperties(before, this.documentType)
        if (request !== this.latest) return undefined
        this.last = { text: before, read }
        this.dropOlder(read)
        edits = this.edits
        if (edits.size === 0 && moves.length === 0)
          return { before, after: before, ...refused }
        for (const [name, edit] of edits)
          edit.replaces ??= valueIn(read, name) ?? ""
        after = await client.writeProperties(
          before,
          this.over(read),
          this.documentType,
        )
      } catch (cause) {
        if (request !== this.latest) return undefined
        // The text may have been refused for something half typed in it.
        if (now() !== before || edits !== this.edits) continue
        if (moves.length > 0) {
          // Those before it may be fine without it.
          this.moves = moves.slice(0, -1)
          refused ??= { refused: cause }
          continue
        }
        for (const edit of edits.values()) edit.refused = true
        throw cause
      }
      if (request !== this.latest) return undefined
      if (now() !== before || edits !== this.edits) continue
      this.edits = new Map()
      this.moves = []
      return { before, after, ...refused }
    }
  }

  /** Gives up the edits that were refused. */
  dropRefused() {
    this.keep((edit) => !edit.refused)
  }

  /** The properties `read` from the text, with the edits and moves. */
  private over(read: NoteProperties): Property[] {
    const edited = withChanges(
      read.properties,
      new Map([...this.edits].map(([key, { value }]) => [key, value])),
    )
    return withMoves(edited, this.moves)
  }

  /** Gives up edits of what was written by hand in the text since. */
  private dropOlder(read: NoteProperties) {
    // A header that is half typed may hide them all.
    if (read.error || !read.header) return
    this.keep(
      ({ replaces }, key) =>
        replaces === undefined || (valueIn(read, key) ?? "") === replaces,
    )
  }

  private keep(stays: (edit: Edit, key: string) => boolean) {
    const left = [...this.edits].filter(([key, edit]) => stays(edit, key))
    if (left.length < this.edits.size) this.edits = new Map(left)
  }
}

function valueIn(read: NoteProperties, key: string): string | undefined {
  const property = read.properties.find((one) => one.key === key)
  return property && JSON.stringify(property.value)
}
