import { Excalidraw, serializeAsJSON } from "@excalidraw/excalidraw"
import "@excalidraw/excalidraw/index.css"
import {
  StrictMode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react"
import { createRoot } from "react-dom/client"

import { createSaver, parseDrawing, type SceneData } from "./drawing.ts"
import { announceFlushable, handleFlushMessage } from "./flush-message.ts"
import "./frame.css"

/** How long after the last change a drawing is saved. */
const SAVE_DELAY_MS = 400

type Opened =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; path: string; scene: SceneData | undefined }

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function Drawing({
  path,
  scene,
  theme,
}: {
  path: string
  scene: SceneData | undefined
  theme: RockyTheme
}) {
  const [saveError, setSaveError] = useState<string>()
  const saver = useMemo(
    () =>
      createSaver({
        write: (text) => window.rocky.vault.write(path, text),
        onError: (error) => setSaveError(error?.message),
        delayMs: SAVE_DELAY_MS,
      }),
    [path],
  )
  // A drawing waiting for its delay is saved when the frame is hidden or left.
  useEffect(() => {
    const flush = () => void saver.flush().catch(() => {})
    const message = (event: MessageEvent) => {
      handleFlushMessage(event, window.parent, saver.flush)
    }
    window.addEventListener("message", message)
    announceFlushable(window.parent)
    const hidden = () => {
      if (document.visibilityState === "hidden") flush()
    }
    window.addEventListener("pagehide", flush)
    window.addEventListener("blur", flush)
    document.addEventListener("visibilitychange", hidden)
    return () => {
      window.removeEventListener("message", message)
      window.removeEventListener("pagehide", flush)
      window.removeEventListener("blur", flush)
      document.removeEventListener("visibilitychange", hidden)
      flush()
    }
  }, [saver])
  const initialData = useMemo(
    () => (scene ? { ...scene, scrollToContent: true } : undefined),
    [scene],
  )
  return (
    <div data-drawing="">
      {saveError && (
        <p role="alert" data-notice="">
          The drawing could not be saved: {saveError}
        </p>
      )}
      <Excalidraw
        // oxlint-disable-next-line typescript/no-explicit-any
        initialData={initialData as any}
        theme={theme}
        onChange={(elements, appState, files) =>
          saver.change(serializeAsJSON(elements, appState, files, "local"))
        }
        UIOptions={{
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            export: false,
            saveAsImage: false,
            toggleTheme: false,
          },
        }}
      />
    </div>
  )
}

function App() {
  const [opened, setOpened] = useState<Opened>({ status: "loading" })
  const [theme, setTheme] = useState<RockyTheme>("light")
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  useEffect(() => {
    window.rocky.on("init", ({ context, theme: initial }) => {
      setTheme(initial)
      if (context.kind !== "file") {
        setOpened({
          status: "error",
          message: "Open a .excalidraw file to draw.",
        })
        return
      }
      window.rocky.vault.read(context.path).then(
        (text) => {
          try {
            setOpened({
              status: "ready",
              path: context.path,
              scene: parseDrawing(text),
            })
          } catch (cause) {
            setOpened({ status: "error", message: describe(cause) })
          }
        },
        (cause: unknown) =>
          setOpened({ status: "error", message: describe(cause) }),
      )
    })
    window.rocky.on("theme", (message) => setTheme(message.theme))
  }, [])
  if (opened.status === "loading") return <p data-notice="">Loading…</p>
  if (opened.status === "error") {
    return (
      <p role="alert" data-notice="">
        {opened.message}
      </p>
    )
  }
  return <Drawing path={opened.path} scene={opened.scene} theme={theme} />
}

const root = document.getElementById("root")
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
