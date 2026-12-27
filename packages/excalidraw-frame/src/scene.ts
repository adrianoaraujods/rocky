import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"

import { withArrowEnds } from "./formula.ts"

// What the page's own changes to a drawing have in common.

export type SceneElement = ReturnType<
  ExcalidrawImperativeAPI["getSceneElements"]
>[number]
export type FileId = keyof ReturnType<ExcalidrawImperativeAPI["getFiles"]>

/** What Excalidraw tells by that an element is another one than before. */
export const touched = (element: SceneElement) => ({
  version: element.version + 1,
  versionNonce: Math.floor(Math.random() * 2 ** 31),
  updated: Date.now(),
})

/**
 * `elements` with `placed` in place of `old`, and the ends of arrows at it.
 * Excalidraw moves those only as the user moves things. An arrow with corners
 * finds its own way, the next time it is moved.
 */
export function replaced(
  elements: readonly SceneElement[],
  old: SceneElement,
  placed: SceneElement,
): SceneElement[] {
  return elements.map((element) => {
    if (element === old) return placed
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
}
