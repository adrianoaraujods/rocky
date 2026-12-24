import {
  Excalidraw,
  hashElementsVersion,
  serializeAsJSON,
} from "@excalidraw/excalidraw"
import "@excalidraw/excalidraw/index.css"
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import {
  type ComponentProps,
  StrictMode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react"
import { createRoot } from "react-dom/client"

import { createSaver, linkIn, parseDrawing, type SceneData } from "./drawing.ts"
import { servePictures } from "./export.ts"
import {
  announceFlushable,
  handleFlushMessage,
  savesReporter,
} from "./flush-message.ts"
import "./frame.css"

/** How long after the last change a drawing is saved. */
const SAVE_DELAY_MS = 400

type LinkEvent = Parameters<
  NonNullable<ComponentProps<typeof Excalidraw>["onLinkOpen"]>
>[1]

type Opened =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready"
      path: string
      scene: SceneData | undefined
      readOnly: boolean
    }

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Asks the host to open the link of an element: the frame can open nothing. */
function openLink(link: string, { nativeEvent }: LinkEvent["detail"]) {
  const { clientX, clientY, ctrlKey, metaKey, shiftKey } = nativeEvent
  window.parent.postMessage(
    {
      rocky: 1,
      event: "link.open",
      link,
      beside: ctrlKey || metaKey,
      system: shiftKey,
      x: clientX,
      y: clientY,
    },
    "*",
  )
}

/**
 * What is another one once anything that `serializeAsJSON` writes has changed,
 * told without writing the drawing out.
 */
function versionOf(
  ...[elements, appState, files]: Parameters<
    NonNullable<ComponentProps<typeof Excalidraw>["onChange"]>
  >
): string {
  const { gridSize, gridStep, gridModeEnabled, viewBackgroundColor } = appState
  return JSON.stringify([
    hashElementsVersion(elements),
    Object.keys(files),
    gridSize,
    gridStep,
    gridModeEnabled,
    viewBackgroundColor,
  ])
}

/** Zooms out until the whole drawing is in view, once it is there. */
function showAll(api: ExcalidrawImperativeAPI) {
  const stop = api.onChange((elements) => {
    if (elements.length === 0) return
    stop()
    api.scrollToContent(elements, { fitToContent: true, animate: false })
  })
}

function Drawing({
  path,
  scene,
  readOnly,
  theme,
}: {
  path: string
  scene: SceneData | undefined
  /** The drawing is only looked at, and never saved. */
  readOnly: boolean
  theme: RockyTheme
}) {
  const saver = useMemo(() => {
    const report = savesReporter(window.parent)
    return createSaver({
      write: (text) => window.rocky.vault.write(path, text),
      onError: (error) => report({ error: error?.message }),
      onUnsaved: (unsaved) => report({ unsaved }),
      delayMs: SAVE_DELAY_MS,
    })
  }, [path])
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
      <Excalidraw
        // oxlint-disable-next-line typescript/no-explicit-any
        initialData={initialData as any}
        theme={theme}
        viewModeEnabled={readOnly || undefined}
        onLinkOpen={(element, event) => {
          event.preventDefault()
          // Excalidraw rewrites the links it loads; the file has them whole.
          const written = readOnly && linkIn(scene, element.id)
          const loaded = element.link?.replaceAll("&quot;", '"') ?? ""
          openLink(written || loaded, event.detail)
        }}
        excalidrawAPI={readOnly ? showAll : undefined}
        onChange={
          readOnly
            ? undefined
            : (elements, appState, files) =>
                saver.change(
                  () => serializeAsJSON(elements, appState, files, "local"),
                  versionOf(elements, appState, files),
                )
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
      if (context.kind === "export") {
        servePictures(window.parent)
        return
      }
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
              readOnly: context.readOnly === true,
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
  return (
    <Drawing
      path={opened.path}
      scene={opened.scene}
      readOnly={opened.readOnly}
      theme={theme}
    />
  )
}

const root = document.getElementById("root")
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
