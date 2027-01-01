import {
  Excalidraw,
  MainMenu,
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

import { createSaver, parseDrawing, type SceneData } from "./drawing.ts"
import { serveLinks } from "./element-links.ts"
import { servePictures } from "./export.ts"
import { openFormula, serveFormulas } from "./formulas.ts"
import { serveMeasuring } from "./measure.ts"
import { pickPicture, serveVaultPictures } from "./vault-pictures.ts"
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

// A middle click on the link that Excalidraw shows over an element is left to
// the browser, which opens nothing from here: it asks for a new tab, as a click
// with Ctrl does. On the canvas the middle button moves the view.
document.addEventListener("auxclick", (event) => {
  const link =
    event.button === 1 &&
    event.target instanceof Element &&
    event.target.closest("a.excalidraw-hyperlinkContainer-link")
  if (!link) return
  event.preventDefault()
  const { clientX, clientY } = event
  link.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      clientX,
      clientY,
    }),
  )
})

/**
 * Excalidraw's own menu, for what a drawing in Rocky has of it, with the
 * drawing's properties, the box for a formula and the choice of an image, which
 * the host shows. Images are only chosen where there is a vault.
 */
function DrawingMenu({ hasVault }: { hasVault: boolean }) {
  return (
    <MainMenu>
      <MainMenu.Item
        icon={<PropertiesIcon />}
        onSelect={() =>
          window.parent.postMessage({ rocky: 1, event: "properties.open" }, "*")
        }
      >
        Properties
      </MainMenu.Item>
      <MainMenu.Item icon={<FormulaIcon />} onSelect={() => openFormula()}>
        Insert formula
      </MainMenu.Item>
      {hasVault && (
        <MainMenu.Item icon={<PictureIcon />} onSelect={pickPicture}>
          Insert image from vault
        </MainMenu.Item>
      )}
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.Separator />
      <MainMenu.Group title="Excalidraw links">
        <MainMenu.DefaultItems.Socials />
      </MainMenu.Group>
      <MainMenu.Separator />
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  )
}

/** A list. */
const PropertiesIcon = () => (
  <MenuIcon d="M4 6h3M4 12h3M4 18h3M11 6h9M11 12h9M11 18h9" />
)

/** A square root. */
const FormulaIcon = () => (
  <MenuIcon d="M3 13h2.5l3 6L12 5h9M13.5 11l5 7M18.5 11l-5 7" />
)

/** Hills under a sun, in a frame. */
const PictureIcon = () => (
  <MenuIcon d="M4 5h16v14H4zM4 16l4.5-5 4 4.5 2.5-2.5 5 5M15.5 9h.01" />
)

/** A path in the strokes of Excalidraw's icons. */
function MenuIcon({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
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
  const [api, setApi] = useState<ExcalidrawImperativeAPI>()
  const [hasVault, setHasVault] = useState(false)
  useEffect(
    () => (api && !readOnly ? serveFormulas(api) : undefined),
    [api, readOnly],
  )
  useEffect(
    () => (api && !readOnly ? serveMeasuring(api) : undefined),
    [api, readOnly],
  )
  useEffect(
    () => (api && !readOnly ? serveLinks(api) : undefined),
    [api, readOnly],
  )
  useEffect(() => {
    if (!api || readOnly) return undefined
    const version = () =>
      versionOf(
        api.getSceneElementsIncludingDeleted(),
        api.getAppState(),
        api.getFiles(),
      )
    return serveVaultPictures(
      api,
      (change) => {
        const before = version()
        change()
        saver.adopt(before, version())
      },
      () => setHasVault(true),
    )
  }, [api, readOnly, saver])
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
          openLink(element.link ?? "", event.detail)
        }}
        excalidrawAPI={readOnly ? showAll : setApi}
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
      >
        {!readOnly && <DrawingMenu hasVault={hasVault} />}
      </Excalidraw>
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
