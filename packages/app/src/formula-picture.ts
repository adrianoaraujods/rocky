// The fonts have to be there to measure with.
import "katex/dist/katex.min.css"

import type { FormulaPicture } from "@rocky/excalidraw-frame/formula"
import { render as renderMath } from "katex"
import sheet from "katex/dist/katex.min.css?inline"
import type { Font, PathCommand } from "opentype.js"

import { LATEX_LIMITS } from "./latex-limits.ts"

// Formulas as pictures that look the same in any app. A picture can load no
// font, and browsers draw MathML each in its own way (Chromium leaves brackets
// small and boxes out), so KaTeX sets the formula on the page and its letters
// and lines are copied as shapes.

/** The size of the letters in a drawing, the same as of a text in it. */
const FONT_SIZE = 20
/** They are measured larger: browsers round to whole pixels in places. */
const SCALE = 10
/** Black as Excalidraw has it, which it turns light on a dark page. */
const INK = "#1e1e1e"
/** Around the formula, for the edges of slanted letters. */
const MARGIN = 1

const SVG = "http://www.w3.org/2000/svg"

type Box = { left: number; top: number; right: number; bottom: number }

const number = (value: number) => String(Math.round(value * 100) / 100)

/** Where KaTeX's fonts are, by family, weight and style. */
const fontUrls = new Map<string, string>()
const fontKey = (family: string, weight: string, style: string) =>
  `${family} ${weight === "bold" || Number(weight) >= 600 ? "bold" : "normal"} ${style === "italic" ? "italic" : "normal"}`
for (const [face] of sheet.matchAll(/@font-face\s*\{[^}]*\}/g)) {
  const value = (name: string) =>
    new RegExp(`${name}:\\s*["']?([\\w-]+)`).exec(face)?.[1] ?? ""
  const url = /url\(["']?([^"')]+)["']?\)\s*format\(["']truetype["']\)/.exec(
    face,
  )?.[1]
  if (url)
    fontUrls.set(
      fontKey(value("font-family"), value("font-weight"), value("font-style")),
      url,
    )
}

const fonts = new Map<string, Promise<Font>>()

function loadFont(key: string, url: string): Promise<Font> {
  const known = fonts.get(key)
  if (known) return known
  const loading = (async () => {
    const [{ parse }, response] = await Promise.all([
      import("opentype.js"),
      fetch(url),
    ])
    if (!response.ok) throw new Error("A font of the formula did not load.")
    return parse(await response.arrayBuffer())
  })()
  fonts.set(key, loading)
  // It may load the next time.
  loading.catch(() => fonts.delete(key))
  return loading
}

/** A letter's outline. The library's own writer makes NaN of some numbers. */
function pathData(commands: readonly PathCommand[]): string {
  return commands
    .map((command) => {
      const points: number[] = []
      if ("x1" in command) points.push(command.x1, command.y1)
      if ("x2" in command) points.push(command.x2, command.y2)
      if ("x" in command) points.push(command.x, command.y)
      return command.type + points.map(number).join(" ")
    })
    .join("")
}

/** A piece of text, with the font KaTeX's style sheet gives it. */
type Piece = {
  node: Text
  style: CSSStyleDeclaration
  /** At the bottom of it is the line the letters stand on. */
  probe: HTMLElement
  font: Font | undefined
}

async function readPieces(root: HTMLElement): Promise<Piece[]> {
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
  const nodes: Text[] = []
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    // KaTeX has zero-width spaces for old browsers.
    if (node.data.replace(/[\s\u200b]/g, "")) nodes.push(node)
  }
  return Promise.all(
    nodes.map(async (node) => {
      const parent = node.parentElement as HTMLElement
      const style = getComputedStyle(parent)
      const probe = doc.createElement("i")
      probe.style.cssText =
        "all:initial;display:inline-block;width:0;height:0;vertical-align:baseline"
      node.before(probe)
      const family = style.fontFamily.split(",")[0]?.replace(/["']/g, "").trim()
      const key = fontKey(family ?? "", style.fontWeight, style.fontStyle)
      const url = fontUrls.get(key)
      if (!url) return { node, style, probe, font: undefined }
      const [font] = await Promise.all([
        loadFont(key, url),
        doc.fonts.load(
          `${style.fontStyle} ${style.fontWeight} 20px ${family}`,
          node.data,
        ),
      ])
      return { node, style, probe, font }
    }),
  )
}

const isClear = (color: string) =>
  color === "transparent" || /^rgba\(.*, 0\)$/.test(color)

/** Copies what is drawn in `root` into an SVG, in the order it is drawn. */
function copyShapes(root: HTMLElement, pieces: readonly Piece[]) {
  const doc = root.ownerDocument
  const origin = root.getBoundingClientRect()
  const svg = doc.createElementNS(SVG, "svg")
  const bounds: Box = { left: 0, top: 0, right: 0, bottom: 0 }
  const include = (box: Box) => {
    bounds.left = Math.min(bounds.left, box.left)
    bounds.top = Math.min(bounds.top, box.top)
    bounds.right = Math.max(bounds.right, box.right)
    bounds.bottom = Math.max(bounds.bottom, box.bottom)
  }
  const boxOf = (rect: DOMRect): Box => ({
    left: (rect.left - origin.left) / SCALE,
    top: (rect.top - origin.top) / SCALE,
    right: (rect.right - origin.left) / SCALE,
    bottom: (rect.bottom - origin.top) / SCALE,
  })
  include(boxOf(origin))

  const add = (
    parent: Element,
    name: string,
    attributes: Record<string, string | number>,
  ) => {
    const element = doc.createElementNS(SVG, name)
    for (const [key, value] of Object.entries(attributes))
      element.setAttribute(
        key,
        typeof value === "number" ? number(value) : value,
      )
    parent.append(element)
    return element
  }

  const place = ({ left, top, right, bottom }: Box) => ({
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  })

  /** The background and the borders, of which KaTeX makes all its lines. */
  function copyBox(element: Element) {
    const style = getComputedStyle(element)
    const box = boxOf(element.getBoundingClientRect())
    if (!isClear(style.backgroundColor) && box.right > box.left) {
      add(svg, "rect", { ...place(box), fill: style.backgroundColor })
      include(box)
    }
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const line = style.getPropertyValue(`border-${side}-style`)
      const color = style.getPropertyValue(`border-${side}-color`)
      const size =
        parseFloat(style.getPropertyValue(`border-${side}-width`)) / SCALE
      if (!(size > 0) || line === "none" || line === "hidden" || isClear(color))
        continue
      const edge = { ...box }
      if (side === "top") edge.bottom = box.top + size
      if (side === "right") edge.left = box.right - size
      if (side === "bottom") edge.top = box.bottom - size
      if (side === "left") edge.right = box.left + size
      if (edge.right <= edge.left || edge.bottom <= edge.top) continue
      include(edge)
      if (line === "dashed") {
        const x = (edge.left + edge.right) / 2
        const y = (edge.top + edge.bottom) / 2
        const across = side === "top" || side === "bottom"
        add(svg, "path", {
          d: across
            ? `M${number(edge.left)} ${number(y)}H${number(edge.right)}`
            : `M${number(x)} ${number(edge.top)}V${number(edge.bottom)}`,
          stroke: color,
          "stroke-width": size,
          "stroke-dasharray": `${number(size * 3)} ${number(size * 3)}`,
        })
      } else add(svg, "rect", { ...place(edge), fill: color })
    }
  }

  /** What KaTeX draws itself: roots, braces, wide accents, strokes. */
  function copyDrawing(element: SVGSVGElement) {
    const whole = boxOf(element.getBoundingClientRect())
    const shown = { ...whole }
    for (
      let parent = element.parentElement;
      parent && parent !== root;
      parent = parent.parentElement
    ) {
      if (getComputedStyle(parent).overflowX !== "hidden") continue
      const box = boxOf(parent.getBoundingClientRect())
      shown.left = Math.max(shown.left, box.left)
      shown.top = Math.max(shown.top, box.top)
      shown.right = Math.min(shown.right, box.right)
      shown.bottom = Math.min(shown.bottom, box.bottom)
    }
    if (shown.right <= shown.left || shown.bottom <= shown.top) return
    include(shown)
    const style = getComputedStyle(element)
    const window = add(svg, "svg", place(shown))
    const copy = element.cloneNode(true) as SVGSVGElement
    copy.removeAttribute("style")
    const { x, y, width, height } = place(whole)
    for (const [name, value] of Object.entries({
      x: number(x - shown.left),
      y: number(y - shown.top),
      width: number(width),
      height: number(height),
      fill: style.color,
      stroke: style.color,
      // Strokes are as wide as the letters say.
      "font-size": number(parseFloat(style.fontSize) / SCALE),
    }))
      copy.setAttribute(name, value)
    for (const path of copy.querySelectorAll("path"))
      path.setAttribute("stroke", "none")
    window.append(copy)
  }

  function copyText({ node, style, probe, font }: Piece) {
    if (isClear(style.color)) return
    const size = parseFloat(style.fontSize) / SCALE
    const y = boxOf(probe.getBoundingClientRect()).bottom
    const range = doc.createRange()
    /** Letters KaTeX has no font for, left to the app that shows it. */
    const spell = (from: number, to: number) => {
      range.setStart(node, from)
      range.setEnd(node, to)
      const box = boxOf(range.getBoundingClientRect())
      if (box.right <= box.left) return
      include(box)
      add(svg, "text", {
        x: box.left,
        y,
        "font-size": size,
        "font-family": style.fontFamily.replace(/["']?KaTeX_\w+["']?,\s*/g, ""),
        "font-weight": style.fontWeight,
        "font-style": style.fontStyle,
        textLength: box.right - box.left,
        lengthAdjust: "spacingAndGlyphs",
        fill: style.color,
      }).textContent = node.data.slice(from, to)
    }
    let outline = ""
    let unknown: number | undefined
    let at = 0
    for (const letter of node.data) {
      const index = font?.charToGlyphIndex(letter) ?? 0
      if (font && index > 0) {
        if (unknown !== undefined) spell(unknown, at)
        unknown = undefined
        range.setStart(node, at)
        range.setEnd(node, at + letter.length)
        const { left } = boxOf(range.getBoundingClientRect())
        const path = font.glyphs.get(index).getPath(left, y, size)
        if (path.commands.length > 0) {
          const { x1, y1, x2, y2 } = path.getBoundingBox()
          include({ left: x1, top: y1, right: x2, bottom: y2 })
          outline += pathData(path.commands)
        }
      } else unknown ??= at
      at += letter.length
    }
    if (unknown !== undefined) spell(unknown, at)
    if (outline) add(svg, "path", { d: outline, fill: style.color })
  }

  const pieceOf = new Map(pieces.map((piece) => [piece.node as Node, piece]))
  const probes = new Set<Node>(pieces.map(({ probe }) => probe))
  const copy = (element: Element) => {
    if (element.localName === "svg") {
      copyDrawing(element as SVGSVGElement)
      return
    }
    copyBox(element)
    for (const child of element.childNodes) {
      const piece = pieceOf.get(child)
      if (piece) copyText(piece)
      else if (child.nodeType === 1 && !probes.has(child))
        copy(child as Element)
    }
  }
  copy(root)

  const width = Math.ceil(bounds.right - bounds.left + 2 * MARGIN)
  const height = Math.ceil(bounds.bottom - bounds.top + 2 * MARGIN)
  svg.setAttribute(
    "viewBox",
    [bounds.left - MARGIN, bounds.top - MARGIN, width, height]
      .map(number)
      .join(" "),
  )
  return { svg, width, height }
}

function base64(text: string): string {
  let binary = ""
  for (const byte of new TextEncoder().encode(text))
    binary += String.fromCharCode(byte)
  return btoa(binary)
}

/**
 * LaTeX as a formula to put in a drawing: an SVG of shapes alone, with its size
 * there. LaTeX with an error in it throws, unless `showErrors`, which draws it
 * as a note shows it. With `shape`, the picture says it is of that size, which
 * the formula fills without stretching.
 */
export async function formulaPicture(
  source: string,
  doc: Document,
  {
    showErrors = false,
    shape,
  }: {
    showErrors?: boolean
    shape?: { width?: number; height?: number }
  } = {},
): Promise<FormulaPicture> {
  const holder = doc.createElement("div")
  holder.style.cssText =
    "all:initial;position:fixed;left:0;top:0;visibility:hidden;pointer-events:none"
  // Out of reach of the page's styles, and of the user's own.
  const shadow = holder.attachShadow({ mode: "open" })
  const style = doc.createElement("style")
  // The number of an equation would be over it, in a box no wider than it.
  style.textContent = `${sheet}
.katex-display { margin: 0; width: max-content; }
.katex-display > .katex > .katex-html > .tag { position: static; margin-left: 2em; }`
  const root = doc.createElement("div")
  root.style.cssText = `width:max-content;font-size:${FONT_SIZE * SCALE}px;color:${INK}`
  shadow.append(style, root)
  try {
    renderMath(source, root, {
      ...LATEX_LIMITS,
      displayMode: true,
      output: "html",
      throwOnError: !showErrors,
    })
  } catch (cause) {
    if (!showErrors) throw cause
    // KaTeX shows what it cannot read, but fails at a letter it has no face of.
    root.textContent = source
    root.style.color = "#cc0000"
  }
  // KaTeX makes its letters larger than those around it.
  for (const formula of root.querySelectorAll<HTMLElement>(".katex"))
    formula.style.fontSize = "1em"
  doc.body.append(holder)
  try {
    const { svg, width, height } = copyShapes(root, await readPieces(root))
    svg.setAttribute("width", number(shape?.width || width))
    svg.setAttribute("height", number(shape?.height || height))
    const text = new XMLSerializer().serializeToString(svg)
    return {
      source,
      language: "latex",
      dataURL: `data:image/svg+xml;base64,${base64(text)}`,
      width,
      height,
    }
  } finally {
    holder.remove()
  }
}
