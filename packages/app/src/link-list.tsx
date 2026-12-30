import type { ReactNode } from "react"

/** How many links a dialog lists: a sheet may have one in every row. */
const LINKS_SHOWN = 500

/** What a dialog tells of links or files, one to a line. */
export function LinkList({ children: lines }: { children: ReactNode[] }) {
  return (
    <ul className="max-h-40 shrink-0 list-disc overflow-y-auto pl-5 wrap-anywhere">
      {lines.slice(0, LINKS_SHOWN).map((line, index) => (
        <li key={index}>{line}</li>
      ))}
      {lines.length > LINKS_SHOWN && (
        <li>{`And ${lines.length - LINKS_SHOWN} more`}</li>
      )}
    </ul>
  )
}
