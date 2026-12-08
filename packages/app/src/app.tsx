import { Button } from "@rocky/ui/components/button"
import { MoonIcon, SunIcon } from "lucide-react"

import { systemTheme, type Theme, useTheme } from "./theme.ts"

export type AppProps = {
  /** Theme to start in. Defaults to the OS preference. */
  initialTheme?: Theme
}

/** The Rocky app shell, shared by every entry point (web, Tauri). */
export function App({ initialTheme = systemTheme() }: AppProps) {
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
      <main className="flex-1" />
    </div>
  )
}
