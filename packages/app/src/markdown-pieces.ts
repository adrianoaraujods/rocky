import type { Construct } from "codemirror-obsidian-md/editor"

import { isNoteText } from "./markdown-maths.ts"

// The parser takes more than twice as long for a text twice as long, and all of
// a note was read again after each pause in typing: seconds for a long change
// log. A long note is read in pieces instead, each where nothing before it goes
// on, and only those that are not as they were are read again.

type Node = Construct["node"]

/** From which length a note is read in pieces, and about how long each is. */
export type PieceSizes = { long: number; piece: number }
export const PIECES: PieceSizes = { long: 32_000, piece: 8_000 }

/** A piece of a note, with its constructs as if it started the note. */
type Piece = {
  constructs: Construct[]
  /** Whether what it ends in goes on after it, such as a fence left open. */
  open: boolean
}

/** The constructs of a text, and the place that its nodes count from. */
export type ReadPiece = (text: string) => {
  constructs: Construct[]
  /** The last block. */
  last: Node | undefined
}

/** The pieces of the last note read, and of the one that is being read. */
let before = new Map<string, Piece>()
let now = new Map<string, Piece>()

/** A note is about to be read: the pieces of the last one may still be right. */
export function nextNote() {
  before = now
  now = new Map()
}

function readPiece(text: string, read: ReadPiece): Piece {
  const known = now.get(text) ?? before.get(text)
  if (known) {
    now.set(text, known)
    return known
  }
  const { constructs, last } = read(text)
  const piece = { constructs, open: last !== undefined && isOpen(text, last) }
  now.set(text, piece)
  return piece
}

/** The ends of HTML that goes on over blank lines, by how it starts. */
const HTML_ENDS: [RegExp, RegExp][] = [
  [
    /^<(?:script|pre|style|textarea)(?:[\s>]|$)/i,
    /<\/(?:script|pre|style|textarea)>/i,
  ],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [/^<![a-z]/i, />/],
]

/** Whether the block `node`, the last of `text`, would go on after `text`. */
function isOpen(text: string, node: Node): boolean {
  // The last thing in a list or a quote takes the blank line under it too.
  const inside = "children" in node ? node.children?.at(-1) : undefined
  if (inside) return isOpen(text, inside)
  const { start, end } = node.position ?? {}
  const source = text.slice(start?.offset, end?.offset).trim()
  if (node.type === "code") {
    const fence = /^(?:`{3,}|~{3,})/.exec(source)?.[0]
    if (!fence) return false
    const line = source.lastIndexOf("\n") + 1
    // One further in than the first may be text of the code: rather too much is
    // read at once than cut in two.
    const [, lead = "", last = ""] =
      /^((?:[ \t]*>)*[ \t]*)(.*)$/.exec(source.slice(line)) ?? []
    const closes = last.length >= fence.length && !last.replaceAll(fence[0], "")
    const before = text.slice(0, start?.offset)
    const first = before.slice(before.lastIndexOf("\n") + 1)
    const isFurtherIn =
      lead.includes("\t") ||
      lead.length > first.length ||
      lead.split(">").length !== first.split(">").length
    return line === 0 || !closes || isFurtherIn
  }
  if (node.type !== "html") return false
  const [, ends] = HTML_ENDS.find(([starts]) => starts.test(source)) ?? []
  return ends !== undefined && !ends.test(source)
}

/**
 * Where `text` can be cut: before a line of plain text or a heading, under a
 * blank line. Every list, quote and formula ends there.
 */
function cutsOf(text: string, size: number): number[] {
  const cuts = [0]
  for (const { 0: found, index } of text.matchAll(
    /\n[ \t]*\r?\n(?=[#\p{L}])/gu,
  )) {
    const at = index + found.length
    if (at - (cuts.at(-1) ?? 0) < size) continue
    const end = text.indexOf("\n", at)
    if (isNoteText(text.slice(at, end < 0 ? undefined : end))) cuts.push(at)
  }
  return cuts
}

const FIRST_WORD = /^\s*((?:\\.|[^\s\][\\])*)/
const FIRST_WORDS = /\[\s*((?:\\.|[^\s\][\\])*)/g

/** The name of a definition up to its first space, or a footnote's. */
const firstWord = (name: string) =>
  (FIRST_WORD.exec(name)?.[1] ?? "").toLowerCase().toUpperCase()

/** What `constructs` define, as they are named between `[` and `]`. */
const definedIn = (constructs: readonly Construct[]) =>
  constructs.flatMap(({ node }) =>
    node.type === "definition"
      ? [node.identifier]
      : node.type === "footnoteDefinition"
        ? [`^${node.identifier}`]
        : [],
  )

/**
 * A copy of what is written to after it was read: a table's links and which
 * number a footnote has depend on the rest of the note.
 */
function copied(node: Node): Node {
  if (node.type === "table") return structuredClone(node)
  return /footnote/i.test(node.type) ? { ...node } : node
}

/**
 * The constructs of a long `text`, which `read` reads a piece of, and the place
 * that the nodes of the one at a place count from.
 */
export function readInPieces(text: string, size: number, read: ReadPiece) {
  const cuts = [...cutsOf(text, size), text.length]
  const parts: { from: number; source: string; piece: Piece }[] = []
  for (let at = 0; at + 1 < cuts.length; ) {
    const from = cuts[at] ?? 0
    // One that goes on is read with twice as much after it each time.
    for (let more = 1; ; more *= 2) {
      const next = Math.min(at + more, cuts.length - 1)
      const source = text.slice(from, cuts[next])
      const piece = readPiece(source, read)
      if (piece.open && next < cuts.length - 1) continue
      parts.push({ from, source, piece })
      at = next
      break
    }
  }

  // A `[name]` is a link only when the note says somewhere what it leads to.
  const named = new Map<string, Set<string>>()
  for (const { piece } of parts)
    for (const name of definedIn(piece.constructs)) {
      const word = firstWord(name)
      named.set(word, (named.get(word) ?? new Set()).add(name))
    }
  const bases: { from: number; base: number }[] = []
  const constructs: Construct[] = []
  for (const { from, source, piece } of parts) {
    let { constructs: found } = piece
    let start = ""
    if (named.size > 0) {
      const own = new Set(definedIn(found))
      const missing = new Set<string>()
      for (const [, word = ""] of source.matchAll(FIRST_WORDS))
        for (const name of named.get(firstWord(word)) ?? [])
          if (!own.has(name)) missing.add(name)
      if (missing.size > 0) {
        // The text keeps what is indented under it from going on in a footnote.
        start = `${[...missing].map((name) => `[${name}]: x\n\n`).join("")}x\n\n`
        found = readPiece(start + source, read).constructs
      }
    }
    const base = from - start.length
    bases.push({ from, base })
    for (const construct of found)
      if (construct.from >= start.length)
        constructs.push({
          ...construct,
          node: copied(construct.node),
          from: construct.from + base,
          to: construct.to + base,
        })
  }
  const baseAt = (place: number) => {
    let [low, high] = [0, bases.length - 1]
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if ((bases[middle]?.from ?? 0) <= place) low = middle
      else high = middle - 1
    }
    return bases[low]?.base ?? 0
  }
  return { constructs, baseAt }
}
