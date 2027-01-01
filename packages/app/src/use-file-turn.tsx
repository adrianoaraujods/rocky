import {
  type RefObject,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"

import { type OpenPage, OpenPagesContext } from "./open-pages.ts"

/**
 * Whether the page in `container` waits for another one with its file, which has
 * edits to save (see `OpenPages`), and what the user is shown then.
 */
export function useFileTurn(
  container: RefObject<HTMLElement | null>,
  { file, readAgain, flush }: Omit<OpenPage, "wait">,
) {
  const pages = use(OpenPagesContext)
  const own = useRef<OpenPage>(undefined)
  const [waits, setWaits] = useState(false)
  // Whether the other page could not save, or not yet.
  const [stuck, setStuck] = useState(false)
  // Whether the user is to go on here once it did.
  const asked = useRef(false)

  useEffect(() => {
    if (!pages) return
    const page: OpenPage = {
      file,
      readAgain,
      flush,
      wait(on) {
        setWaits(on)
        if (!on) setStuck(false)
      },
    }
    own.current = page
    return pages.add(page)
  }, [pages, file, readAgain, flush])

  useEffect(() => {
    if (waits || !asked.current) return
    asked.current = false
    container.current?.querySelector("iframe")?.focus()
  }, [waits, container])

  const setEdits = useCallback(
    (edits: boolean) => {
      if (own.current) pages?.edits(own.current, edits)
    },
    [pages],
  )

  function takeTurn() {
    if (!own.current) return
    asked.current = true
    pages?.takeTurn(own.current).catch(() => setStuck(true))
  }

  return {
    waits,
    setEdits,
    /** Shown over the page while it waits. */
    cover: waits && (
      <button
        type="button"
        data-waits
        onClick={takeTurn}
        // The keyboard comes to this in place of the page.
        onFocus={takeTurn}
        className="absolute inset-0 z-10 flex cursor-default items-start justify-center p-2 outline-none"
      >
        <span
          role={stuck ? "status" : undefined}
          className={
            stuck
              ? "bg-popover text-popover-foreground rounded-md border px-3 py-1.5 text-sm shadow-md"
              : "sr-only"
          }
        >
          {stuck
            ? "This file has edits in another tab that are not saved yet"
            : "Edit here once the other tab has saved this file"}
        </span>
      </button>
    ),
  }
}
