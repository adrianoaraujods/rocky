import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw"
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"

import {
  type FormulaPicture,
  formulaOf,
  withArrowEnds,
  withFormula,
  withFormulaData,
} from "./formula.ts"

// Formulas in the drawing that is open. The host has the box they are written
// in, and makes their pictures: the page asks for the one and is sent the other.

type SceneElement = ReturnType<
  ExcalidrawImperativeAPI["getSceneElements"]
>[number]
type FileId = keyof ReturnType<ExcalidrawImperativeAPI["getFiles"]>

/** How long two taps are a double one, as Excalidraw has it. */
const DOUBLE_TAP_MS = 300
/** How far apart they may be, and a finger may slip in one, in pixels. */
const TAP_REACH = 24

/** Asks the host for the box, for a new formula or the one in `element`. */
export function openFormula(element?: SceneElement) {
  window.parent.postMessage(
    {
      rocky: 1,
      event: "formula.open",
      element: element?.id,
      source: element && formulaOf(element)?.source,
    },
    "*",
  )
}

/** The formula that is selected, alone. */
function selectedFormula(
  api: ExcalidrawImperativeAPI,
): SceneElement | undefined {
  const { selectedElementIds, viewModeEnabled, croppingElementId } =
    api.getAppState()
  if (viewModeEnabled || croppingElementId) return undefined
  const selected = api
    .getSceneElements()
    .filter(({ id }) => selectedElementIds[id])
  const [only] = selected
  return selected.length === 1 && only && formulaOf(only) ? only : undefined
}

/** Puts `picture` in the drawing, in place of the formula in `id` or as new. */
function place(
  api: ExcalidrawImperativeAPI,
  picture: FormulaPicture,
  id: string | undefined,
) {
  const elements = api.getSceneElementsIncludingDeleted()
  const old = id === undefined ? undefined : elements.find((e) => e.id === id)
  if (id !== undefined && (!old || old.isDeleted || old.type !== "image"))
    throw new Error("The formula is no longer in the drawing.")
  // Another picture is another file: a copy of the formula, or undoing this,
  // still shows the old one.
  const fileId = crypto.randomUUID() as string as FileId & SceneElement["id"]
  const touched = (element: SceneElement) => ({
    version: element.version + 1,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
    updated: Date.now(),
  })
  let next: SceneElement[]
  let placed: SceneElement
  if (old?.type === "image") {
    const before = old.fileId ? api.getFiles()[old.fileId]?.dataURL : undefined
    placed = {
      ...withFormula(old, picture, before),
      fileId: fileId as NonNullable<typeof old.fileId>,
      status: "saved",
      ...touched(old),
    }
    next = elements.map((element) => {
      if (element === old) return placed
      // Excalidraw moves the ends of arrows only as the user moves things.
      // One with corners finds its own way, the next time it is moved.
      return element.type === "arrow" &&
        !("elbowed" in element && element.elbowed) &&
        (element.startBinding?.elementId === old.id ||
          element.endBinding?.elementId === old.id)
        ? ({
            ...withArrowEnds(element, old.id, old, placed),
            ...touched(element),
          } as SceneElement)
        : element
    })
  } else {
    const { width, height, scrollX, scrollY, zoom } = api.getAppState()
    const [made] = convertToExcalidrawElements([
      {
        type: "image",
        fileId: fileId as never,
        status: "saved",
        x: width / 2 / zoom.value - scrollX - picture.width / 2,
        y: height / 2 / zoom.value - scrollY - picture.height / 2,
        width: picture.width,
        height: picture.height,
        customData: withFormulaData(undefined, picture),
      },
    ])
    if (!made) throw new Error("The formula could not be made.")
    placed = made
    next = [...elements, made]
  }
  api.addFiles([
    {
      id: fileId as never,
      dataURL: picture.dataURL as never,
      mimeType: "image/svg+xml",
      created: Date.now(),
    },
  ])
  if (!old) api.setActiveTool({ type: "selection" })
  const { selectedGroupIds, editingGroupId } = api.getAppState()
  api.updateScene({
    elements: next,
    appState: {
      selectedElementIds: { [placed.id]: true },
      // A new one is in no group.
      selectedGroupIds: old ? selectedGroupIds : {},
      editingGroupId: old ? editingGroupId : null,
    },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
}

const isNear = (one: Touch, other: Touch | undefined) =>
  other !== undefined &&
  Math.hypot(one.clientX - other.clientX, one.clientY - other.clientY) <
    TAP_REACH

/**
 * The page gets the focus back from the box, but Excalidraw takes keys only
 * while something in it has it, which its menu, once closed, has not.
 */
function onFocus() {
  if (document.activeElement === document.body)
    document
      .querySelector<HTMLElement>(".excalidraw-container")
      ?.focus({ preventScroll: true })
}

/**
 * Takes formulas from the host, and opens the box for the selected one on a
 * double click, a double tap or Enter, which would crop any other picture.
 */
export function serveFormulas(api: ExcalidrawImperativeAPI): () => void {
  const parent = window.parent
  const onMessage = ({ source, data }: MessageEvent) => {
    if (source !== parent || data?.event !== "formula.place") return
    let error: string | undefined
    try {
      place(api, data.picture, data.element)
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    parent.postMessage(
      {
        rocky: 1,
        event: "formula.placed",
        requestId: data.requestId,
        ...(error === undefined ? {} : { error }),
      },
      "*",
    )
  }
  /** Opens the box in place of what Excalidraw would do. */
  const edit = (event: Event) => {
    const formula = selectedFormula(api)
    if (!formula) return
    event.preventDefault()
    event.stopImmediatePropagation()
    openFormula(formula)
  }
  const onCanvas = ({ target }: Event) =>
    target instanceof HTMLCanvasElement &&
    api.getAppState().activeTool.type === "selection"
  const onDoubleClick = (event: MouseEvent) => {
    if (onCanvas(event)) edit(event)
  }
  // Two taps in one place, the second of them no drag.
  let first: { time: number; touch: Touch } | undefined
  let second: Touch | undefined
  const onTouchStart = (event: TouchEvent) => {
    const [touch] = event.touches
    const last = first
    first = undefined
    second = undefined
    if (!touch || event.touches.length > 1 || !onCanvas(event)) return
    if (!last || event.timeStamp - last.time >= DOUBLE_TAP_MS) {
      first = { time: event.timeStamp, touch }
      return
    }
    if (!selectedFormula(api)) return
    // Excalidraw would crop it, wherever the second one is.
    event.stopImmediatePropagation()
    if (isNear(last.touch, touch)) second = touch
  }
  const onTouchEnd = (event: TouchEvent) => {
    const touch = event.changedTouches[0]
    if (second && touch && isNear(second, touch)) edit(event)
    second = undefined
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const { key, ctrlKey, metaKey, altKey, shiftKey, target } = event
    if (key !== "Enter" || ctrlKey || metaKey || altKey || shiftKey) return
    if (event.isComposing || event.repeat) return
    if (
      target instanceof Element &&
      target.closest("input, textarea, select, button, a, [role=dialog]")
    )
      return
    edit(event)
  }
  window.addEventListener("focus", onFocus)
  window.addEventListener("message", onMessage)
  // Ahead of Excalidraw.
  window.addEventListener("dblclick", onDoubleClick, true)
  window.addEventListener("touchstart", onTouchStart, {
    capture: true,
    passive: false,
  })
  window.addEventListener("touchend", onTouchEnd, {
    capture: true,
    passive: false,
  })
  window.addEventListener("keydown", onKeyDown, true)
  parent.postMessage({ rocky: 1, event: "formula.ready" }, "*")
  return () => {
    window.removeEventListener("focus", onFocus)
    window.removeEventListener("message", onMessage)
    window.removeEventListener("dblclick", onDoubleClick, true)
    window.removeEventListener("touchstart", onTouchStart, true)
    window.removeEventListener("touchend", onTouchEnd, true)
    window.removeEventListener("keydown", onKeyDown, true)
  }
}
