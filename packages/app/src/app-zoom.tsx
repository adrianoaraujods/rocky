import type { WindowHost } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { toast } from "@rocky/ui/components/sonner"
import { MinusIcon, PlusIcon } from "lucide-react"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { Section } from "./settings-section.tsx"

// The scale of the whole app, which the desktop shell gives its webview
// (ADR-0033). Browsers and Android have a zoom of their own.

/**
 * The scales the app can have, those of browsers. The shell refuses any outside
 * them (`ZOOMS` in `apps/tauri/src-tauri/src/window_settings.rs`).
 */
const ZOOM_STEPS = [
  0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3,
] as const

/** The commands that change the scale, and which scale each gives. */
const ZOOM_COMMANDS = new Map<string, (zoom: number) => number>([
  ["zoom-in", (zoom) => ZOOM_STEPS.find((step) => step > zoom) ?? zoom],
  ["zoom-out", (zoom) => ZOOM_STEPS.findLast((step) => step < zoom) ?? zoom],
  ["reset-zoom", () => 1],
])

export const isZoomCommand = (runs: string) => ZOOM_COMMANDS.has(runs)

export type AppZoom = {
  /** The scale the app has. */
  zoom: number
  /** Whether the command `runs` would change it. */
  canRun: (runs: string) => boolean
  run: (runs: string) => void
}

/** The app's zoom; undefined where Rocky leaves it to the platform. */
export const AppZoomContext = createContext<AppZoom | undefined>(undefined)

export function useAppZoom(host: WindowHost | undefined): AppZoom | undefined {
  const [zoom, setZoom] = useState(host?.zoom ?? 1)
  // The scale asked for last; keys can come faster than the shell answers.
  const wanted = useRef(zoom)
  const given = useRef(zoom)
  const changing = useRef(false)
  const failure = useRef<string | number>(undefined)

  // Another of the app's windows changed it. One changed here meanwhile wins.
  useEffect(
    () =>
      host?.watchZoom((next) => {
        if (changing.current) return
        wanted.current = next
        given.current = next
        setZoom(next)
      }),
    [host],
  )

  const run = useCallback(
    async (runs: string) => {
      const next = ZOOM_COMMANDS.get(runs)?.(wanted.current)
      if (!host || next === undefined) return
      wanted.current = next
      if (changing.current) return
      changing.current = true
      try {
        while (wanted.current !== given.current) {
          const asked = wanted.current
          await host.setZoom(asked)
          given.current = asked
          setZoom(asked)
        }
        if (failure.current !== undefined) toast.dismiss(failure.current)
        failure.current = undefined
      } catch (cause) {
        wanted.current = given.current
        failure.current = toast.error(
          `The zoom could not be changed: ${String(cause)}`,
          { id: failure.current, closeButton: true, duration: Infinity },
        )
      } finally {
        changing.current = false
      }
    },
    [host],
  )

  return useMemo(
    () =>
      host && {
        zoom,
        canRun: (runs) => ZOOM_COMMANDS.get(runs)?.(zoom) !== zoom,
        run: (runs) => void run(runs),
      },
    [host, zoom, run],
  )
}

/** The app's scale in the settings, with the commands that change it. */
export function ZoomSetting() {
  const appZoom = useContext(AppZoomContext)
  if (!appZoom) return null
  const { zoom, canRun, run } = appZoom
  return (
    <Section
      title="Zoom"
      help="Scales the whole app, in every vault on this device."
    >
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={!canRun("zoom-out")}
          focusableWhenDisabled
          onClick={() => run("zoom-out")}
        >
          <MinusIcon aria-hidden />
        </Button>
        <output aria-label="Zoom" className="w-12 text-center tabular-nums">
          {Math.round(zoom * 100)}%
        </output>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={!canRun("zoom-in")}
          focusableWhenDisabled
          onClick={() => run("zoom-in")}
        >
          <PlusIcon aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!canRun("reset-zoom")}
          focusableWhenDisabled
          onClick={() => run("reset-zoom")}
        >
          Reset zoom
        </Button>
      </div>
    </Section>
  )
}
