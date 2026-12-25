// Rocky: links in a frame look as they do in the app's own pages.
//
// Typst knows no hover, and lays a link out in pieces: one for each line it
// wraps over, and one more wherever its text changes (bold, code). Its SVG
// covers each piece with an `<a>` of its own, a transparent rectangle that
// comes right after the piece's text. Here the pieces of a link become one
// `<a>`, so that the browser sees one link, with an underline under each line
// of its text. The text goes before it in the same group, and not into it:
// Firefox takes a glyph to be as wide as the frame, and so would be the link.
// `theme.css` shows the underlines on hover and
// focus, and for a link that is missing or ambiguous.

const SVG_NS = "http://www.w3.org/2000/svg"

/** An SVG matrix: `x' = a·x + c·y + e` and `y' = b·x + d·y + f`. */
type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number]

/** The transform of an element of Typst's SVG, which has at most one. */
function matrixOf(element: Element): Matrix {
  const transform = element.getAttribute("transform") ?? ""
  const [, name, body = ""] = /^(\w+)\(([^)]*)\)$/.exec(transform) ?? []
  const [a = 0, b, c = 0, d = 1, e = 0, f = 0] = body
    .split(/[\s,]+/)
    .map(Number)
  if (name === "translate") return [1, 0, 0, 1, a, b ?? 0]
  if (name === "scale") return [a, 0, 0, b ?? a, 0, 0]
  return name === "matrix" ? [a, b ?? 0, c, d, e, f] : [1, 0, 0, 1, 0, 0]
}

/**
 * The place of `matrix` in the plane of `turn`, whose rows are as turned and as
 * large as it is. What is on one line of a link has the same `y` there.
 */
function placeIn(turn: Matrix, matrix: Matrix): { x: number; y: number } {
  const [a, b, c, d] = turn
  const size = a * d - b * c
  return {
    x: (d * matrix[4] - c * matrix[5]) / size,
    y: (a * matrix[5] - b * matrix[4]) / size,
  }
}

/** Whether `one` and `other` turn and scale alike, wherever they are. */
function sameTurn(one: Matrix, other: Matrix): boolean {
  return [0, 1, 2, 3].every(
    (index) => Math.abs((one[index] ?? 0) - (other[index] ?? 0)) < 1e-4,
  )
}

type Box = { left: number; top: number; right: number; bottom: number }

/** A text of a link, or an underline below several on one line. */
type Run = {
  left: number
  right: number
  baseline: number
  size: number
  color: string
}

/** What is known of a link while its pieces are read. */
type Link = {
  /** Holds the text of the link, and then its `<a>`. */
  group: Element
  anchor: Element
  turn: Matrix
  /** The last piece of it. */
  box: Box
  runs: Run[]
}

/** The text that `element` draws; none for a space or for another element. */
function runOf(element: Element, turn: Matrix, box: Box): Run | null {
  const glyphs = [...element.children].filter(
    ({ localName }) => localName === "use",
  )
  // Typst draws text upside down, as the coordinates of a font go up.
  const [a, b, c, d, e, f] = matrixOf(element)
  if (glyphs.length === 0 || !sameTurn(turn, [a, b, -c, -d, e, f])) return null
  const { x, y } = placeIn(turn, [a, b, c, d, e, f])
  // The engine leaves these out of a frame it could not match with its texts.
  const size = Number(element.getAttribute("data-size") ?? 16)
  const width = Number(element.getAttribute("data-width") ?? box.right - x)
  const color = glyphs
    .map((glyph) => glyph.getAttribute("fill"))
    .find((fill) => fill !== null)
  return {
    left: x,
    right: x + width,
    baseline: y,
    size,
    color: color ?? "var(--typst-color-accent)",
  }
}

/** Joins the texts on one line: an underline goes on below a small index. */
function linesOf(runs: readonly Run[]): Run[] {
  const lines: Run[] = []
  for (const run of runs) {
    const line = lines.at(-1)
    const size = Math.max(run.size, line?.size ?? 0)
    if (
      !line ||
      Math.abs(run.baseline - line.baseline) > size * 0.9 ||
      run.left < line.left - size ||
      run.left > line.right + size * 1.5
    ) {
      lines.push({ ...run })
      continue
    }
    line.left = Math.min(line.left, run.left)
    line.right = Math.max(line.right, run.right)
    if (run.size > line.size) {
      line.size = run.size
      line.baseline = run.baseline
    }
  }
  return lines
}

/** Draws the underlines of a link whose pieces were all read. */
function underline({ anchor, turn, runs }: Link): void {
  const [a, b, c, d] = turn
  for (const { left, right, baseline, size, color } of linesOf(runs)) {
    const y = String(baseline + size * 0.15)
    const line = document.createElementNS(SVG_NS, "line")
    line.setAttribute("class", "rocky-link-underline")
    if (!sameTurn(turn, [1, 0, 0, 1, 0, 0]))
      line.setAttribute("transform", `matrix(${a} ${b} ${c} ${d} 0 0)`)
    line.setAttribute("x1", String(left))
    line.setAttribute("x2", String(right))
    line.setAttribute("y1", y)
    line.setAttribute("y2", y)
    line.setAttribute("stroke", color)
    line.setAttribute("stroke-width", String(size / 16))
    anchor.append(line)
  }
}

/**
 * What was drawn since the link before `piece`. `apart` says that some of it is
 * text outside `box`, the area of the piece: it is not the link's.
 */
function drawnBefore(piece: Element, turn: Matrix, box: Box) {
  const drawn: Element[] = []
  let before = piece.previousElementSibling
  while (before && !before.matches("a, .rocky-link-group")) {
    if (before.localName === "g") {
      const { x, y } = placeIn(turn, matrixOf(before))
      const inside =
        x > box.left - 0.01 &&
        x < box.right + 0.01 &&
        y > box.top - 0.01 &&
        y < box.bottom + 0.01
      if (!inside) return { drawn, apart: true }
    }
    drawn.unshift(before)
    before = before.previousElementSibling
  }
  return { drawn, apart: false }
}

/** Whether `next` is where the text goes on after `box`: beside or below it. */
function goesOn(box: Box, next: Box): boolean {
  const height = Math.min(box.bottom - box.top, next.bottom - next.top)
  const near = Math.max(4, height * 0.35)
  const beside =
    next.top < box.bottom &&
    next.bottom > box.top &&
    next.left < box.right + near &&
    next.right > box.left - near
  const below = next.top > box.top + height / 2 && next.top < box.bottom + near
  return beside || below
}

/**
 * Makes one `<a>` of the pieces of each link in a frame's SVG, in one group with
 * the link's text, and with an underline for each line of it. A picture has none.
 */
export function joinLinkPieces(container: Element): void {
  let link: Link | null = null
  for (const piece of container.querySelectorAll("a[href]")) {
    const area = piece.firstElementChild
    if (area?.localName !== "rect") continue
    const turn = matrixOf(piece)
    const { x, y } = placeIn(turn, turn)
    const box: Box = {
      left: x,
      top: y,
      right: x + Number(area.getAttribute("width")),
      bottom: y + Number(area.getAttribute("height")),
    }
    const { drawn, apart } = drawnBefore(piece, turn, box)
    const runs = drawn.flatMap((element) => runOf(element, turn, box) ?? [])
    const transform = piece.getAttribute("transform")
    if (transform) area.setAttribute("transform", transform)

    if (
      link &&
      !apart &&
      link.group.parentNode === piece.parentNode &&
      link.anchor.getAttribute("href") === piece.getAttribute("href") &&
      sameTurn(link.turn, turn) &&
      goesOn(link.box, box)
    ) {
      link.anchor.before(...drawn)
      link.anchor.append(area)
      link.box = box
      link.runs.push(...runs)
      piece.remove()
      continue
    }
    if (link) underline(link)
    // What is drawn behind the text can be behind the whole note.
    while (drawn[0] && drawn[0].localName !== "g") drawn.shift()
    const group = document.createElementNS(SVG_NS, "g")
    group.setAttribute("class", "rocky-link-group")
    piece.replaceWith(group)
    piece.removeAttribute("transform")
    group.append(...drawn, piece)
    link = { group, anchor: piece, turn, box, runs }
  }
  if (link) underline(link)
}
