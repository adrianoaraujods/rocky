import type { EditorView } from "@codemirror/view"
import { type ReactNode, type RefObject, useEffect, useRef } from "react"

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
  return (
    <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto">
      <div
        data-note-column={wide ? "wide" : ""}
        className="mx-auto flex w-full flex-col gap-4 py-4"
      >
        {children}
      </div>
    </div>
  )
}
