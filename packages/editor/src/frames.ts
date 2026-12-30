// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

import type { EditorState, Range } from "@codemirror/state"
import { Decoration, type EditorView, WidgetType } from "@codemirror/view"
import type { Frame } from "@rocky/engine"

import { joinLinkPieces } from "./frame-links.ts"
import {
  chipOf,
  chipTarget,
  linkPlaceOf,
  markChips,
  previewExcerpt,
  rockyLinksFacet,
  webLinkOf,
} from "./links.ts"

/** A frame whose SVG is known: the engine's, or the cached copy for its hash. */
export type RenderedFrame = Frame & { svg: string }

const SVG_NS = "http://www.w3.org/2000/svg"

/**
 * The compiled size of a frame, from the markup's viewBox. The viewBox is the
 * page width the engine laid out at (pt), and the editor renders one Typst
 * point per CSS pixel, so the numbers map to px directly.
 *
 * `frame.width` is the chunk's bounding-box width, which does not change with
 * the pane for fixed-size blocks (images, boxes). The viewBox width is the size
 * to pin: a render laid out for a wider pane must keep its size, not be
 * stretched by CSS while a resize is in flight.
 */
export function frameSize(frame: RenderedFrame): {
  width: number
  height: number
} {
  const match = frame.svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)

  return {
    width: match ? Number(match[1]) : frame.width,
    height: match ? Number(match[2]) : frame.height,
  }
}

/**
 * Places the glyph and gradient definitions a frame set references, in one
 * hidden `<svg>` per editor. Ids are content hashes, so a newer block still
 * answers every reference an older frame makes.
 */
export class SharedDefs {
  private host: SVGSVGElement | undefined
  private markup = ""

  install(defs: string | null): void {
    // A compile that needed no definitions leaves whatever is already there.
    if (!defs || defs === this.markup) return

    if (!this.host?.isConnected) {
      // An `<svg>` sized to nothing, with a real `<defs>` inside. A `<symbol>`
      // never paints, so nothing here can affect layout.
      const host = document.createElementNS(SVG_NS, "svg")
      host.setAttribute("width", "0")
      host.setAttribute("height", "0")
      host.setAttribute("aria-hidden", "true")
      host.style.position = "absolute"
      host.append(document.createElementNS(SVG_NS, "defs"))
      document.body.append(host)
      this.host = host
    }

    const element = this.host.firstElementChild
    if (element) element.innerHTML = defs
    this.markup = defs
  }

  destroy(): void {
    this.host?.remove()
    this.host = undefined
    this.markup = ""
  }
}

/**
 * True when no selection range touches `from..to`, so the frame renders as a
 * widget instead of showing source. An unfocused editor shows every frame.
 */
export function frameIsInactive(
  state: EditorState,
  focused: boolean,
  from: number,
  to: number,
): boolean {
  if (!focused) return true

  return state.selection.ranges.every(
    (range) => range.to < from || range.from > to,
  )
}

/**
 * Line decorations that stand in for a frame while the cursor is inside it:
 * the source stays visible with the frame's height reserved, so the page does
 * not jump between render and source. The first line is padded down to the
 * frame's first line box, and the last line is stretched so the block's lines
 * add up to the frame's height.
 *
 * `lineHeights` holds the measured heights of the block's source lines, keyed
 * by line start. Lines not measured yet count as zero, which over-reserves
 * until the view measures them (before the next paint).
 */
export function frameActiveDecorations(
  state: EditorState,
  frame: Frame,
  lineHeights: ReadonlyMap<number, number>,
): Range<Decoration>[] {
  const decorations: Range<Decoration>[] = []
  const textTop = Number.isFinite(frame.textTop)
    ? Math.max(0, frame.textTop)
    : 0

  const startLine = state.doc.lineAt(frame.from).number
  const endLine = state.doc.lineAt(frame.to).number
  let above = 0

  for (let number = startLine; number <= endLine; number++) {
    const line = state.doc.line(number)
    let style = ""
    if (number === startLine && textTop > 0)
      style += `box-sizing:border-box;padding-top:${textTop}px;`

    if (number === endLine) {
      style += `min-height:${Math.max(0, frame.height - above)}px;`
    } else {
      above += lineHeights.get(line.from) ?? 0
    }

    decorations.push(
      Decoration.line({
        class: "cm-activeLine typst-active-block",
        attributes: { style },
      }).range(line.from),
    )
  }

  return decorations
}

/**
 * Opens a clicked frame for editing, given the frame's DOM and content hash.
 * The widget's DOM outlives position shifts (see `TypstWidget.eq`), so the
 * live preview finds the frame's current source range itself.
 *
 * Rocky: a finger also gives `touch`, the point it landed on; the caret goes
 * to the source under that point once the block shows its source, or, for a
 * long press, the word there is selected.
 */
export type OpenFrame = (
  view: EditorView,
  dom: HTMLElement,
  hash: number,
  touch?: { x: number; y: number; selectWord: boolean },
) => void

/** Whether `event` happened on a link inside a frame. */
function onLink(event: Event): boolean {
  return (event.target as Element | null)?.closest?.("a[href]") != null
}

// Rocky: the one link preview on screen (#66). Module-level, so hovering
// another chip replaces whatever is showing. `token` tells a preview that
// resolved after its chip was left that it is stale.
let previewTooltip: HTMLElement | null = null
let previewChip: Element | null = null
let previewToken: object | null = null

function removeLinkPreview(): void {
  previewTooltip?.remove()
  previewTooltip = null
  previewChip = null
  previewToken = null
}

/** A rendered frame standing in for its block's source. */
export class TypstWidget extends WidgetType {
  readonly frame: RenderedFrame
  private readonly open: OpenFrame
  private readonly size: { width: number; height: number }

  constructor(frame: RenderedFrame, open: OpenFrame) {
    super()
    this.frame = frame
    this.open = open
    this.size = frameSize(frame)
  }

  /**
   * Frames with the same content and size draw the same thing. Positions are
   * left out on purpose: typing above a frame moves its source, and the frame
   * keeps its DOM instead of being drawn again.
   */
  override eq(other: TypstWidget): boolean {
    return (
      other.frame.hash === this.frame.hash &&
      other.size.width === this.size.width &&
      other.size.height === this.size.height
    )
  }

  /**
   * Events inside a frame belong to the frame itself — except drags: dropping
   * onto a rendered frame is dropping into the editor there, so CodeMirror
   * must see the whole drag sequence, `drop` included (issue #64). Everything
   * else stays ignored, keeping the frame's own pointer handling.
   */
  override ignoreEvent(event: Event): boolean {
    return event.type !== "drop" && !event.type.startsWith("drag")
  }

  toDOM(view: EditorView): HTMLElement {
    const container = document.createElement("div")
    container.className = "typst-render"
    container.dataset.typstFrame = ""
    container.dataset.hash = String(this.frame.hash)
    container.setAttribute("role", "figure")
    container.setAttribute("aria-label", "Rendered Typst")
    // The pinned size keeps the render from scaling while the pane is
    // narrower than what it was compiled for (see theme.css).
    container.style.setProperty("--render-w", `${this.size.width}px`)
    container.style.setProperty("--render-h", `${this.size.height}px`)
    container.style.height = `${this.size.height}px`
    container.innerHTML = this.frame.svg
    // Rocky: links, those into the vault marked with what they resolve to.
    joinLinkPieces(container)
    markChips(container, view.state.facet(rockyLinksFacet))

    // Rocky: whether the last pointer down on this frame was a finger. A tap
    // arrives as a mouse event after the finger lifts.
    let touch = false
    container.addEventListener("pointerdown", (event) => {
      touch = event.pointerType === "touch"
    })
    container.addEventListener("mousedown", (event) => {
      // Rocky: pressing a chip neither opens the block nor moves focus.
      if (chipOf(event)) return event.preventDefault()
      // Other links inside frames are left to the browser.
      if (onLink(event)) return
      event.preventDefault()
      const { clientX: x, clientY: y } = event
      this.open(
        view,
        container,
        this.frame.hash,
        touch ? { x, y, selectWord: false } : undefined,
      )
    })

    // Rocky: clicking a chip follows its link in the app; the browser never
    // sees the vault's URL. A click that also holds Ctrl or Cmd, or of the
    // middle button, opens the target in a new tab.
    container.addEventListener("click", (event) => {
      const chip = chipOf(event)
      if (!chip) {
        // Rocky: an `http(s)` link goes to the host first (a web page tab);
        // Ctrl, Cmd or Shift asks for the system browser. A link the host
        // leaves alone keeps the browser's default.
        const address = webLinkOf(event)
        const taken =
          address !== null &&
          view.state
            .facet(rockyLinksFacet)
            ?.openWeb?.(
              address,
              event.ctrlKey || event.metaKey || event.shiftKey,
            )
        if (taken) event.preventDefault()
        return
      }
      event.preventDefault()
      view.state
        .facet(rockyLinksFacet)
        ?.follow(
          chipTarget(chip),
          linkPlaceOf(event, chip),
          event.ctrlKey || event.metaKey,
        )
    })
    container.addEventListener("auxclick", (event) => {
      const chip = chipOf(event)
      if (!chip) return
      event.preventDefault()
      if (event.button !== 1) return
      view.state
        .facet(rockyLinksFacet)
        ?.follow(chipTarget(chip), linkPlaceOf(event, chip), true)
    })

    // Rocky: hovering a chip previews its target (#66). The host's optional
    // `preview` answers with the target note's source; its excerpt shows in a
    // tooltip under the chip, replaced by the next chip's and gone on mouseout.
    container.addEventListener("mouseover", (event) => {
      const chip = chipOf(event)
      if (!chip || chip === previewChip) return
      const links = view.state.facet(rockyLinksFacet)
      if (!links?.preview) return
      removeLinkPreview()
      const token = {}
      const place = linkPlaceOf(event, chip)
      previewChip = chip
      previewToken = token
      links.preview(chipTarget(chip)).then(
        (text) => {
          if (previewToken !== token || !chip.isConnected) return
          const tooltip = document.createElement("div")
          tooltip.className = "rocky-link-preview"
          tooltip.setAttribute("role", "tooltip")
          tooltip.textContent = previewExcerpt(text)
          // Absolute inside the editor: CodeMirror does not position it, and
          // a static box would anchor the tooltip to some outer ancestor.
          if (getComputedStyle(view.dom).position === "static")
            view.dom.style.position = "relative"
          const host = view.dom.getBoundingClientRect()
          const rect = place.getBoundingClientRect()
          tooltip.style.left = `${rect.left - host.left}px`
          tooltip.style.top = `${rect.bottom - host.top}px`
          view.dom.append(tooltip)
          previewTooltip = tooltip
        },
        () => undefined,
      )
    })
    container.addEventListener("mouseout", (event) => {
      const chip = chipOf(event)
      if (!chip) return
      const to = event.relatedTarget
      if (to instanceof Node && chip.contains(to)) return
      removeLinkPreview()
    })

    // Rocky: a long press opens the block with the word under the finger
    // selected, instead of the WebView's menu for the SVG.
    container.addEventListener("contextmenu", (event) => {
      if (!touch || onLink(event)) return
      event.preventDefault()
      const { clientX: x, clientY: y } = event
      this.open(view, container, this.frame.hash, { x, y, selectWord: true })
    })

    return container
  }

  override get estimatedHeight(): number {
    return this.size.height
  }
}
