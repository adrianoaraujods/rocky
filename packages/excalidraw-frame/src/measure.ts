import {
  CaptureUpdateAction,
  FONT_FAMILY,
  restoreElements,
} from "@excalidraw/excalidraw"
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"

import { type SceneElement, touched } from "./scene.ts"

type Data = Record<string, unknown> | undefined

/**
 * Whether Rocky changed the text of `element` outside this page, as it does in
 * a drawing made from a template (`drawing.rs`), so that its box is still that
 * of the text before.
 */
const isUnmeasured = (element: SceneElement) =>
  element.type === "text" &&
  (element.customData?.rocky as Data)?.unmeasured === true

function measured(data: SceneElement["customData"]) {
  const { rocky, ...others } = data ?? {}
  const { unmeasured: _, ...kept } = (rocky as Data) ?? {}
  const left =
    Object.keys(kept).length > 0 ? { ...others, rocky: kept } : others
  return Object.keys(left).length > 0 ? left : undefined
}

/**
 * Gives each text whose box is not its own one that fits, once the drawing is
 * there: the page is then told of its first change, after it knows what the
 * file holds, so these are saved as an edit is.
 */
export function serveMeasuring(api: ExcalidrawImperativeAPI): () => void {
  const stop = api.onChange(() => {
    stop()
    void measureTexts(api)
  })
  return stop
}

async function measureTexts(api: ExcalidrawImperativeAPI) {
  const waiting = api.getSceneElements().filter(isUnmeasured)
  if (waiting.length === 0) return
  // Measured in another font, they would get another width.
  await Promise.all(
    waiting.map((element) => {
      if (element.type !== "text") return undefined
      const family = Object.entries(FONT_FAMILY).find(
        ([, id]) => id === element.fontFamily,
      )?.[0]
      return document.fonts
        .load(`${element.fontSize}px "${family}"`, element.text)
        .catch(() => undefined)
    }),
  )
  const elements = api.getSceneElementsIncludingDeleted()
  const fitting = new Map(
    restoreElements(elements, null, {
      refreshDimensions: true,
      repairBindings: true,
    }).map((element) => [element.id, element]),
  )
  api.updateScene({
    elements: elements.map((element) => {
      const next = fitting.get(element.id)
      if (!isUnmeasured(element) || next?.type !== "text") return element
      const { text, x, y, width, height } = next
      return {
        ...element,
        text,
        x,
        y,
        width,
        height,
        customData: measured(element.customData),
        ...touched(element),
      } as SceneElement
    }),
    captureUpdate: CaptureUpdateAction.NEVER,
  })
}
