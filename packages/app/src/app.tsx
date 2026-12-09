import type { Engine } from "@rocky/engine"
import { Button } from "@rocky/ui/components/button"
import { MoonIcon, SunIcon } from "lucide-react"

import { NoteEditor } from "./note-editor.tsx"
import sampleNote from "./sample-note.typ?raw"
import { systemTheme, type Theme, useTheme } from "./theme.ts"

export type AppProps = {
  /** Theme to start in. Defaults to the OS preference. */
  initialTheme?: Theme
  /**
   * The Typst engine. Each shell creates it (the web app in a Web Worker).
   * Without one, no note is rendered.
   */
  engine?: Engine
}

/** The Rocky app shell, shared by every entry point (web, Tauri). */
export function App({ initialTheme = systemTheme(), engine }: AppProps) {
  const { theme, toggleTheme } = useTheme(initialTheme)
  const nextTheme = theme === "dark" ? "light" : "dark"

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
      <main className="flex-1">
        {engine && (
          <NoteEditor
            engine={engine}
            title="Welcome to Rocky"
            path="Welcome.typ"
            text={sampleNote}
            theme={theme}
          />
        )}
      </main>
    </div>
  )
}
