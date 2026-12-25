import { EditorView } from "@codemirror/view"
import { type ReactNode, type RefObject, useEffect, useRef } from "react"

import { writingEditor } from "./markdown-table.ts"

/** Room kept around the line being written when its panel gets shorter. */
const CARET_MARGIN_PX = 48

/**
 * The scrolling page a note is written on: one column with a comfortable
 * line length and margins that shrink with the panel (`note-editor.css`).
 * Clicking below the text puts the cursor at its end, as on a blank page.
 */
export function NoteScroller({
  view,
  scrollerRef,
  wide,
  children,
}: {
  view: RefObject<EditorView | null>
  scrollerRef?: RefObject<HTMLDivElement | null>
  /** Room for two columns: the source beside the preview. */
  wide?: boolean
  children: ReactNode
}) {
  const own = useRef<HTMLDivElement>(null)
  const scroller = scrollerRef ?? own
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const onMouseDown = (event: MouseEvent) => {
      const editor = view.current
      if (!editor || event.button !== 0 || event.target !== element) return
      if (event.clientY <= editor.dom.getBoundingClientRect().bottom) return
      // A press on the scrollbar is not on the page.
      if (event.offsetX >= element.clientWidth) return
      if (editor.contentDOM.contentEditable === "false") return
      event.preventDefault()
      editor.dispatch({ selection: { anchor: editor.state.doc.length } })
      editor.focus()
    }
    element.addEventListener("mousedown", onMouseDown)
    return () => element.removeEventListener("mousedown", onMouseDown)
  }, [scroller, view])
  // A panel that gets shorter (a phone's keyboard opening, a divider dragged)
  // keeps the line being written in view, if it was. The panel takes its size
  // after the window's own resize event, so the scroller itself is watched.
  useEffect(() => {
    const element = scroller.current
    if (!element || typeof ResizeObserver === "undefined") return
    let height = element.clientHeight
    const observer = new ResizeObserver(() => {
      const before = height
      height = element.clientHeight
      const editor = view.current && writingEditor(view.current)
      if (height === 0 || height >= before || !editor?.hasFocus) return
      const { main } = editor.state.selection
      const caret = editor.coordsAtPos(main.head)
      const top = element.getBoundingClientRect().top
      if (!caret || caret.bottom < top || caret.top > top + before) return
      if (caret.bottom <= top + height) return
      editor.dispatch({
        effects: EditorView.scrollIntoView(main, {
          y: "nearest",
          yMargin: CARET_MARGIN_PX,
        }),
      })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [scroller, view])
  return (
    <div
      ref={scroller}
      data-note-scroller=""
      className="relative min-h-0 flex-1 overflow-y-auto"
    >
      <div
        data-note-column={wide ? "wide" : ""}
        className="mx-auto flex w-full flex-col gap-4 py-4"
      >
        {children}
      </div>
    </div>
  )
}
