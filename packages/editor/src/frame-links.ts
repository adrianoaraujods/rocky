// Rocky: links in a frame look as they do in the app's own pages.
//
// Typst knows no hover, and lays a link out in pieces: one for each line it
// wraps over, and one more wherever its text changes (bold, code). Its SVG
// covers each piece with an `<a>` of its own, a transparent rectangle that
// comes right after the piece's text. Here the pieces of a link become one
// `<a>` around their text, so that the browser sees one link, with an underline
// under each line of its text. `theme.css` shows the underlines on hover and
// focus, and for a link that is missing or ambiguous.

const SVG_NS = "http://www.w3.org/2000/svg"

/** An SVG matrix: `x' = a·x + c·y + e` and `y' = b·x + d·y + f`. */
type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number]

/** The transform of an element of Typst's SVG, which has at most one. */
function matrixOf(element: Element): Matrix | null {
  const transform = element.getAttribute("transform")
  if (transform === null) return [1, 0, 0, 1, 0, 0]
  const [, name, body] = /^(\w+)\(([^)]*)\)$/.exec(transform) ?? []
  const [a = 0, b, c = 0, d = 1, e = 0, f = 0] = (body ?? "")
    .split(/[\s,]+/)
    .map(Number)
  if (name === "translate") return [1, 0, 0, 1, a, b ?? 0]
  if (name === "scale") return [a, 0, 0, b ?? a, 0, 0]
  return name === "matrix" ? [a, b ?? 0, c, d, e, f] : null
}

/** Where the origin of `element` is, seen from inside `piece`. */
function originIn(piece: Matrix, element: Matrix): { x: number; y: number } {
  const [a, b, c, d, e, f] = piece
  const [dx, dy] = [element[4] - e, element[5] - f]
  const size = a * d - b * c
  return { x: (d * dx - c * dy) / size, y: (a * dy - b * dx) / size }
}

/** Whether text drawn with `text` runs along the rectangle of `piece`. */
function runsAlong(piece: Matrix, text: Matrix): boolean {
  const cross = piece[0] * text[1] - piece[1] * text[0]
  return Math.abs(cross) < 0.001 && piece[0] * text[0] + piece[1] * text[1] > 0
}

type Underline = {
  x1: number
  x2: number
  y: number
  width: number
  color: string
}

/** The underlines of the text in `content`, inside the rectangle of `piece`. */
function underlines(
  piece: Matrix,
  width: number,
  height: number,
  content: readonly Element[],
): Underline[] {
  const lines: { y: number; x: number; end: number; color: string }[] = []
  for (const element of content) {
    const glyphs = [...element.children].filter(
      ({ localName }) => localName === "use",
    )
    const matrix = matrixOf(element)
    if (glyphs.length === 0 || !matrix || !runsAlong(piece, matrix)) continue
    const { x, y } = originIn(piece, matrix)
    const last = Number(glyphs.at(-1)?.getAttribute("x"))
    // How wide the last glyph is, by how far apart the others are.
    const end = x + last + last / Math.max(1, glyphs.length - 1)
    const line = lines.find((other) => Math.abs(other.y - y) < 0.5)
    if (line) {
      line.x = Math.min(line.x, x)
      line.end = Math.max(line.end, end)
    } else {
      lines.push({
        x,
        y,
        end,
        color: glyphs[0]?.getAttribute("fill") ?? "currentColor",
      })
    }
  }
  // The rectangle of a run of text is as high as its line, 1.36 em, and as wide
  // as the text. That of a box is larger, and its text can take several lines.
  const run = lines.length === 1 && Math.abs(lines[0]?.x ?? 1) < 0.5
  const em = run ? height / 1.36 : 16
  return lines.map(({ x, y, end, color }) => ({
    x1: x,
    x2: Math.min(width, lines.length === 1 ? width - x : end),
    y: y + em * 0.15,
    width: em / 16,
    color,
  }))
}

/** What a piece's `<a>` covers, or null when something else is before it. */
function contentOf(
  piece: Element,
  matrix: Matrix,
  width: number,
  height: number,
): { content: Element[]; alone: boolean } {
  const content: Element[] = []
  let before = piece.previousElementSibling
  while (before && before.localName !== "a") {
    const at = matrixOf(before)
    if (!at) return { content, alone: true }
    const { x, y } = originIn(matrix, at)
    if (x < -0.01 || x > width + 0.01 || y < -0.01 || y > height + 0.01)
      return { content, alone: true }
    content.unshift(before)
    before = before.previousElementSibling
  }
  return { content, alone: before === null }
}

/**
 * Makes one `<a>` of the pieces of each link in a frame's SVG, around the
 * link's text and with an underline for each line of it. A picture has none.
 */
export function joinLinkPieces(container: Element): void {
  let link: Element | null = null
  for (const piece of container.querySelectorAll("a[href]")) {
    const area = piece.firstElementChild
    const matrix = matrixOf(piece)
    if (area?.localName !== "rect" || !matrix) continue
    const width = Number(area.getAttribute("width"))
    const height = Number(area.getAttribute("height"))
    const { content, alone } = contentOf(piece, matrix, width, height)

    const part = document.createElementNS(SVG_NS, "g")
    const transform = piece.getAttribute("transform")
    if (transform) part.setAttribute("transform", transform)
    part.append(area)
    for (const line of underlines(matrix, width, height, content)) {
      if (line.x2 - line.x1 < 0.5) continue
      const underline = document.createElementNS(SVG_NS, "line")
      underline.setAttribute("class", "rocky-link-underline")
      underline.setAttribute("x1", String(line.x1))
      underline.setAttribute("x2", String(line.x2))
      underline.setAttribute("y1", String(line.y))
      underline.setAttribute("y2", String(line.y))
      underline.setAttribute("stroke", line.color)
      underline.setAttribute("stroke-width", String(line.width))
      part.append(underline)
    }

    // The same link goes on when only its own text is since its last piece.
    if (
      !alone &&
      link !== null &&
      link.parentNode === piece.parentNode &&
      link.getAttribute("href") === piece.getAttribute("href")
    ) {
      link.append(...content, part)
      piece.remove()
    } else {
      link = piece
      // What is drawn behind the text can be behind the whole note.
      while (content[0] && content[0].localName !== "g") content.shift()
      piece.removeAttribute("transform")
      piece.prepend(...content)
      piece.append(part)
    }
  }
}
