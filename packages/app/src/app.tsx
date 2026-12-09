import type { Client, VaultRef } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { Button } from "@rocky/ui/components/button"
import { ArrowLeftIcon, ArrowRightIcon, MoonIcon, SunIcon } from "lucide-react"
import { type CSSProperties, useRef, useState } from "react"

import { NoteEditor } from "./note-editor.tsx"
import sampleNote from "./sample-note.typ?raw"
import { systemTheme, type Theme, useTheme } from "./theme.ts"
import { VaultNote } from "./vault-note.tsx"
import { type OpenedNote, VaultSidebar } from "./vault-sidebar.tsx"

export type AppProps = {
  /** Theme to start in. Defaults to the OS preference. */
  initialTheme?: Theme
  /**
   * The Typst engine. Each shell creates it (the web app in a Web Worker).
   * Without one, no note is rendered.
   */
  engine?: Engine
  /**
   * The vault core, behind the transport each shell picks (the web app's
   * runs in a Web Worker). Without one, only the sample note is shown.
   */
  client?: Client
  /**
   * Asks the user for a vault to open, such as the desktop's folder dialog;
   * undefined when they cancel. Without one, the browser vault is offered.
   */
  pickVault?: () => Promise<VaultRef | undefined>
  /** What the button that calls `pickVault` says; "Open folder…" by default. */
  pickVaultLabel?: string
  /**
   * Offers the browser vault next to `pickVault` too (the web in Chromium,
   * where a folder can be picked but browser storage stays on offer).
   */
  offerBrowserVault?: boolean
}

/** Where the folder note of `folder` is: `X/X.typ` for folder `X`. */
function folderNote(folder: string): string {
  return `${folder}/${folder.split("/").pop()}.typ`
}

/** The history without the notes at or under the trashed `path`. */
function withoutTrashed(
  trail: { notes: OpenedNote[]; at: number },
  path: string,
) {
  const gone = (n: OpenedNote) =>
    n.path === path || n.path.startsWith(`${path}/`)
  const notes = trail.notes.filter((n) => !gone(n))
  const removedBefore = trail.notes.slice(0, trail.at + 1).filter(gone).length
  const at = Math.min(trail.at - removedBefore, notes.length - 1)
  return { notes, at: notes.length ? Math.max(at, 0) : -1 }
}

/** The Rocky app shell, shared by every entry point (web, Tauri). */
export function App({
  initialTheme = systemTheme(),
  engine,
  client,
  pickVault,
  pickVaultLabel,
  offerBrowserVault,
}: AppProps) {
  const { theme, toggleTheme } = useTheme(initialTheme)
  const [trail, setTrail] = useState<{ notes: OpenedNote[]; at: number }>({
    notes: [],
    at: -1,
  })
  const note: OpenedNote | undefined = trail.notes[trail.at]
  const [candidates, setCandidates] = useState<{
    paths: string[]
    x: number
    y: number
  }>()
  const [notice, setNotice] = useState<string>()
  const saveNote = useRef<() => Promise<void>>(undefined)
  const nextTheme = theme === "dark" ? "light" : "dark"

  /** Opens `next` (or closes the note), after the open one, in the history. */
  function open(next: OpenedNote | undefined) {
    setCandidates(undefined)
    setNotice(undefined)
    setTrail((current) => {
      if (!next) return { notes: [], at: -1 }
      const kept = current.notes.slice(0, current.at + 1)
      return { notes: [...kept, next], at: kept.length }
    })
  }

  /** Goes `step` entries through the history, re-reading the note. */
  async function go(step: number) {
    if (!client) return
    const target = trail.notes[trail.at + step]
    if (!target) return
    await saveNote.current?.()
    setCandidates(undefined)
    setNotice(undefined)
    const text = await client.readNote(target.path)
    setTrail((current) => {
      const notes = [...current.notes]
      notes[current.at + step] = { ...target, text }
      return { notes, at: current.at + step }
    })
  }

  /** Opens the note at vault path `path`, as a link to it was followed. */
  async function openPath(path: string) {
    if (!client) return
    if (!path.endsWith(".typ")) {
      setNotice(`${path} is not a note; it cannot be opened here`)
      return
    }
    await saveNote.current?.()
    const name = (path.split("/").pop() ?? path).replace(/\.typ$/, "")
    open({ path, name, text: await client.readNote(path) })
  }

  /** Follows a clicked `rocky:` link: opens it, or lists its candidates. */
  async function followLink(target: string, chip: Element) {
    if (!client || !note) return
    setNotice(undefined)
    const link = await client.resolveLink(note.path, target)
    if (link.status === "resolved") return openPath(link.path)
    if (link.status === "missing") {
      setCandidates(undefined)
      return setNotice(`Nothing in the vault matches "${target}"`)
    }
    const box = chip.getBoundingClientRect()
    setCandidates({ paths: link.candidates, x: box.left, y: box.bottom })
  }

  /** Follows the open note when it, or a folder holding it, is renamed. */
  async function followRename(from: string, to: string) {
    if (!client || !note) return
    if (note.path !== from && !note.path.startsWith(`${from}/`)) return
    // A folder's folder note is renamed with it (ADR-0022).
    const path =
      note.path === folderNote(from)
        ? folderNote(to)
        : to + note.path.slice(from.length)
    const name = (path.split("/").pop() ?? path).replace(/\.typ$/, "")
    const text = await client.readNote(path)
    setTrail((current) => ({
      ...current,
      notes: current.notes.map((entry) =>
        entry.path === from || entry.path.startsWith(`${from}/`)
          ? { ...entry, path: to + entry.path.slice(from.length) }
          : entry,
      ),
    }))
    setTrail((current) => {
      const notes = [...current.notes]
      notes[current.at] = { path, name, text }
      return { ...current, notes }
    })
  }

  return (
    <div className="flex min-h-svh flex-col">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="font-heading text-sm font-medium">Rocky</span>
          {client && (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Back"
                disabled={trail.at < 1}
                onClick={() => void go(-1)}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Forward"
                disabled={trail.at >= trail.notes.length - 1}
                onClick={() => void go(1)}
              >
                <ArrowRightIcon />
              </Button>
            </>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Switch to ${nextTheme} theme`}
          onClick={toggleTheme}
        >
          {theme === "dark" ? <SunIcon /> : <MoonIcon />}
        </Button>
      </header>
      <div className="flex flex-1">
        {client && (
          <VaultSidebar
            client={client}
            pickVault={pickVault}
            pickVaultLabel={pickVaultLabel}
            offerBrowserVault={offerBrowserVault}
            onOpenNote={open}
            onBeforeRename={async () => saveNote.current?.()}
            onRenamed={(from, to) => void followRename(from, to)}
            onBeforeTrash={async () => saveNote.current?.()}
            onTrashed={(path) =>
              setTrail((current) => withoutTrashed(current, path))
            }
          />
        )}
        <main className="min-w-0 flex-1">
          {engine && client && note ? (
            <VaultNote
              key={note.path}
              client={client}
              engine={engine}
              note={note}
              theme={theme}
              saveRef={saveNote}
              onFollowLink={(target, chip) => void followLink(target, chip)}
            />
          ) : (
            engine && (
              <NoteEditor
                engine={engine}
                title="Welcome to Rocky"
                path="Welcome.typ"
                text={sampleNote}
                theme={theme}
              />
            )
          )}
          {notice && (
            <output className="text-muted-foreground mx-auto max-w-3xl px-6 text-sm">
              {notice}
            </output>
          )}
        </main>
        {candidates && (
          <ul
            aria-label="Link candidates"
            className="bg-popover text-popover-foreground fixed top-(--y) left-(--x) z-50 min-w-48 rounded-md border p-1 shadow-md"
            style={
              {
                "--x": `${candidates.x}px`,
                "--y": `${candidates.y}px`,
              } as CSSProperties
            }
          >
            {candidates.paths.map((path) => (
              <li key={path}>
                <button
                  type="button"
                  className="hover:bg-accent w-full rounded px-2 py-1 text-left text-sm"
                  onClick={() => void openPath(path)}
                >
                  {path}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
