import type { Client, VaultRef } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { Button } from "@rocky/ui/components/button"
import { MoonIcon, SunIcon } from "lucide-react"
import { useRef, useState } from "react"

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
  const [note, setNote] = useState<OpenedNote>()
  const saveNote = useRef<() => Promise<void>>(undefined)
  const nextTheme = theme === "dark" ? "light" : "dark"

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
    setNote({ path, name, text: await client.readNote(path) })
  }

  return (
    <div className="flex min-h-svh flex-col">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <span className="font-heading text-sm font-medium">Rocky</span>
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
            onOpenNote={setNote}
            onBeforeRename={async () => saveNote.current?.()}
            onRenamed={(from, to) => void followRename(from, to)}
            onBeforeTrash={async () => saveNote.current?.()}
            onTrashed={(path) =>
              setNote((open) =>
                open && (open.path === path || open.path.startsWith(`${path}/`))
                  ? undefined
                  : open,
              )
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
        </main>
      </div>
    </div>
  )
}
