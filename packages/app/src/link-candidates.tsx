import type { CSSProperties } from "react"

import { opensOnClick } from "./new-tab-click.ts"

/** The notes a link that is not clear may lead to, next to it. */
export function LinkCandidates({
  paths,
  x,
  y,
  onOpen,
}: {
  paths: readonly string[]
  x: number
  y: number
  onOpen: (path: string, newTab: boolean) => void
}) {
  return (
    <ul
      aria-label="Link candidates"
      data-covers-web-pages
      className="bg-popover text-popover-foreground fixed top-(--y) left-(--x) z-50 min-w-48 rounded-md border p-1 shadow-md"
      style={{ "--x": `${x}px`, "--y": `${y}px` } as CSSProperties}
    >
      {paths.map((path) => (
        <li key={path}>
          <button
            type="button"
            className="hover:bg-accent w-full rounded px-2 py-1 text-left text-sm"
            {...opensOnClick((newTab) => onOpen(path, newTab))}
          >
            {path}
          </button>
        </li>
      ))}
    </ul>
  )
}
