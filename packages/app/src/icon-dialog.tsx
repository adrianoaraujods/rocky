import { Button } from "@rocky/ui/components/button"
import { AppDialog, type AppDialogProps } from "@rocky/ui/components/dialog"
import { Input } from "@rocky/ui/components/input"
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { matchEntry } from "./entry-match.ts"
import { IconGrid } from "./icon-grid.tsx"
import { type IconChoice, loadIconChoices } from "./lucide-icons.ts"
import { readNoteIcon, valueFor } from "./note-icon.ts"
import { messageOf } from "./tab-state.tsx"

export type IconDialogProps = {
  title: string
  /** The `icon` property there is now, whose icon is selected at first. */
  value: string | undefined
  /** Where the focus goes as it closes; by default, back where it was. */
  finalFocus?: AppDialogProps["finalFocus"]
  onClose: () => void
  /** Called with the new `icon` property, when another icon was chosen. */
  onPick: (value: string) => void
}

/** Asks for one of all the icons there are, found by name or keyword. */
export function IconDialog({
  title,
  value,
  finalFocus,
  onClose,
  onPick,
}: IconDialogProps) {
  const input = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const gridId = useId()
  const [set, setSet] = useState<Awaited<ReturnType<typeof loadIconChoices>>>()
  const [error, setError] = useState<string>()
  const [query, setQuery] = useState("")
  const [chosen, setChosen] = useState<string>()
  // Where the arrow keys are in the grid, once they were used.
  const [active, setActive] = useState<string>()

  // The keys pressed in the search before there were icons for them.
  const early = useRef<("ArrowDown" | "Enter")[]>([])

  useEffect(() => {
    let stale = false
    loadIconChoices().then(
      (loaded) => !stale && setSet(loaded),
      (cause: unknown) => !stale && setError(messageOf(cause)),
    )
    return () => {
      stale = true
    }
  }, [])

  const current = useMemo(() => {
    const name = value === undefined ? undefined : readNoteIcon(value)?.name
    return name === undefined ? undefined : set?.findIcon(name)?.name
  }, [set, value])
  const selected = chosen ?? current
  const shown = useMemo(() => found(set?.icons ?? [], query), [set, query])

  /** Selects an icon, which the arrow keys go on from. */
  function choose(name: string) {
    setChosen(name)
    setActive(name)
  }

  function confirm(name = selected) {
    if (name === undefined) return
    onClose()
    // Written another way, it is the icon that the note has already.
    if (name !== current) onPick(valueFor(name))
  }

  /** Goes from the search to its best match, which Enter selects. */
  function toGrid(key: "ArrowDown" | "Enter") {
    if (key === "Enter" && query.trim()) choose(shown[0].name)
    grid.current?.focus()
  }

  // Once the icons are there, and before the next key, which finds them.
  useLayoutEffect(() => {
    const [first, second] = early.current
    if (!set || !first) return
    early.current = []
    if (shown.length === 0) return
    toGrid(first)
    if (first === "Enter" && second === "Enter" && query.trim())
      confirm(shown[0].name)
  })

  return (
    <AppDialog
      open
      title={title}
      onOpenChange={(open) => !open && onClose()}
      // At once, so that what is typed right away is not lost.
      initialFocus={() => {
        input.current?.focus()
        return !input.current
      }}
      finalFocus={finalFocus}
      className="h-144 max-w-xl"
    >
      <Input
        ref={input}
        type="search"
        aria-label="Search icons"
        aria-controls={gridId}
        placeholder="Search icons…"
        autoComplete="off"
        spellCheck={false}
        value={query}
        className="shrink-0"
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(undefined)
          early.current = []
        }}
        onKeyDown={(event) => {
          const { key } = event
          if (event.nativeEvent.isComposing) return
          if (key !== "ArrowDown" && key !== "Enter") return
          event.preventDefault()
          if (shown.length > 0) toGrid(key)
          else if (!set && !event.repeat) early.current.push(key)
        }}
      />
      {error !== undefined ? (
        <p role="alert" className="text-destructive flex-1 text-sm break-words">
          The icons could not be loaded: {error}
        </p>
      ) : set && shown.length === 0 ? (
        <p aria-live="polite" className="flex-1 px-2 py-1 text-sm break-words">
          No icons match “{query.trim()}”
        </p>
      ) : set ? (
        <IconGrid
          ref={grid}
          id={gridId}
          icons={shown}
          // A search leads to its best match, not to what was selected before.
          active={active ?? (query.trim() ? undefined : selected)}
          selected={selected}
          onMove={setActive}
          onLeave={() => input.current?.focus()}
          onSelect={choose}
          onConfirm={confirm}
        />
      ) : (
        <p className="text-muted-foreground flex-1 px-2 py-1 text-sm">
          Loading…
        </p>
      )}
      <div className="flex shrink-0 items-center justify-end gap-2">
        {selected !== undefined && (
          <span className="text-muted-foreground min-w-0 flex-1 truncate text-sm">
            {selected}
          </span>
        )}
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={selected === undefined} onClick={() => confirm()}>
          Confirm
        </Button>
      </div>
    </AppDialog>
  )
}

/** The icons that `query` finds, best first; all of them without one. */
function found(icons: readonly IconChoice[], query: string) {
  const words = query
    .trim()
    .replace(/^lucide:/i, "")
    .replaceAll("-", " ")
  if (!words) return icons
  return icons
    .flatMap((icon) => {
      const label = icon.name.replaceAll("-", " ")
      const match = matchEntry({ label, keywords: icon.keywords }, words)
      return match ? [{ icon, score: match.score }] : []
    })
    .toSorted((a, b) => a.score - b.score)
    .map(({ icon }) => icon)
}
