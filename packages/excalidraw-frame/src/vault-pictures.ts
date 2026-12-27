import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw"
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types"

import { linkedText, NO_HASH } from "./element-links.ts"
import { type DrawnImage, mimeTypeOf, readImage } from "./image.ts"
import { linkTo, nameOf } from "./links.ts"
import {
  pictureFileOf,
  refitted,
  sameProportions,
  type Size,
  type VaultPicture,
  withPictureFile,
} from "./picture-file.ts"
import { gridPlaces } from "./places.ts"
import { type FileId, replaced, type SceneElement, touched } from "./scene.ts"

// Files of the vault in the drawing that is open. The page cannot look in the
// vault: the app sends it what the user dropped or chose, and the pictures that
// the drawing says come from there, again as they change.

/** What the app sends for a file to put in the drawing. */
type VaultItem = { picture: VaultPicture } | { link: RockyPicked }

type ImageElement = SceneElement & { type: "image" }

/** A vault picture as it is now, by the files in the drawing that are of it. */
type Current = Size & {
  fileId: FileId
  same: Set<string>
  /** The sizes it had before, since the drawing was opened. */
  past: Size[]
}

/**
 * The most that the copies in a drawing may take, as text. Each save writes all
 * of them, and Rocky's server takes 64 MB at a time.
 */
const MOST_COPIES = 48 * 1024 * 1024

/** Asks the app to have the user choose an image. */
export const pickPicture = () =>
  window.parent.postMessage({ rocky: 1, event: "picture.pick" }, "*")

/** Whether the user is in the middle of something with the elements. */
const isBusy = (state: AppState) =>
  state.cursorButton === "down" ||
  state.croppingElementId !== null ||
  state.editingTextElement !== null ||
  state.newElement !== null ||
  state.multiElement !== null ||
  state.resizingElement !== null ||
  state.selectedElementsAreBeingDragged

/** Whether `one` has just the proportions of `other`, as a resize keeps them. */
const isShapedAs = (one: Size, other: Size) =>
  Math.abs((one.width * other.height) / (one.height * other.width) - 1) < 1e-3

/**
 * Takes files of the vault from the app. `quietly` runs a change of the drawing
 * that is no edit of the user's. `onVault` is called once the app says that
 * there is a vault to insert images from.
 */
export function serveVaultPictures(
  api: ExcalidrawImperativeAPI,
  quietly: (change: () => void) => void,
  onVault: () => void,
): () => void {
  const parent = window.parent
  const current = new Map<string, Current>()
  /** The size of each file of the drawing that was one of those pictures. */
  const sizes = new Map<string, Size>()
  // One message at a time, as each takes a while to read.
  let queue: Promise<unknown> = Promise.resolve()
  let stopped = false

  /** Adds a picture to the drawing's files. */
  function addFile({ dataURL, width, height }: DrawnImage): FileId {
    const id = crypto.getRandomValues(new Uint32Array(4)).join("-") as FileId
    api.addFiles([
      {
        id: id as never,
        dataURL: dataURL as never,
        mimeType: mimeTypeOf(dataURL) as never,
        created: Date.now(),
      },
    ])
    sizes.set(id, { width, height })
    return id
  }

  /** The file of the drawing that is `image`, the vault's `file` now. */
  function fileOf(file: string, image: DrawnImage): FileId {
    const { width, height } = image
    const was = current.get(file)
    // Excalidraw writes an SVG in its own way as it takes it.
    const added = image.dataURL.startsWith("data:image/svg+xml")
      ? addFile(image)
      : undefined
    const files = api.getFiles()
    const copy = added ? files[added]?.dataURL : image.dataURL
    const isSame = (id: string) => files[id]?.dataURL === copy
    const ids = [
      ...(was?.same ?? []),
      ...api
        .getSceneElementsIncludingDeleted()
        .flatMap((element) =>
          element.type === "image" &&
          element.fileId &&
          pictureFileOf(element) === file
            ? [element.fileId as string]
            : [],
        ),
    ]
    const same = new Set(ids.filter(isSame))
    for (const id of same) sizes.set(id, { width, height })
    const [first] = same
    const fileId = (first as FileId | undefined) ?? added ?? addFile(image)
    same.add(fileId as string)
    const past = (was ? [...was.past, was] : []).filter(
      (size) => !sameProportions(size, image),
    )
    current.set(file, { width, height, fileId, same, past })
    return fileId
  }

  /** `element` with the picture its file is now, or as it is if it has that. */
  function brought(element: ImageElement): ImageElement {
    const now = current.get(pictureFileOf(element) ?? "")
    if (!now) return element
    const has = element.fileId !== null && now.same.has(element.fileId)
    const { crop } = element
    if (has) {
      const fits = crop
        ? crop.naturalWidth === now.width && crop.naturalHeight === now.height
        : // Undoing a resize from before gives it the old picture's shape.
          isShapedAs(element, now) ||
          !now.past.some((past) => isShapedAs(element, past))
      if (fits) return element
    }
    const before = has
      ? now.past.find((past) => isShapedAs(element, past))
      : sizes.get(element.fileId ?? "")
    return {
      ...refitted(element, before, now),
      fileId: now.fileId as ImageElement["fileId"],
      status: "saved",
      ...touched(element),
    }
  }

  /**
   * Has the drawing show its pictures as they are in the vault, unless the user
   * is at something: then once that is done. Undoing brings old pictures back
   * too. It is no step to undo, and no edit to save: the file gets the new
   * pictures with the next one.
   */
  function refresh() {
    if (current.size === 0 || isBusy(api.getAppState())) return
    let elements = api.getSceneElementsIncludingDeleted()
    let changed = false
    for (const element of elements) {
      if (element.type !== "image" || element.isDeleted) continue
      const next = brought(element)
      if (next === element) continue
      elements = replaced(elements, element, next)
      changed = true
    }
    if (!changed) return
    quietly(() =>
      api.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER }),
    )
  }

  async function show(pictures: readonly VaultPicture[]) {
    for (const { file, dataURL } of pictures) {
      // One that cannot be shown may be half written. The copy stays.
      const image = await readImage(dataURL).catch(() => undefined)
      if (!image) continue
      // What the elements had, to keep their crop by.
      for (const element of api.getSceneElements()) {
        if (element.type !== "image" || pictureFileOf(element) !== file)
          continue
        const id = element.fileId
        const copy = id && !sizes.has(id) && api.getFiles()[id]?.dataURL
        if (!copy) continue
        const old = await readImage(copy).catch(() => undefined)
        if (old) sizes.set(id, { width: old.width, height: old.height })
      }
      if (stopped) return
      quietly(() => fileOf(file, image))
    }
    refresh()
  }

  /** How much the copies in the drawing take. */
  function copiesSize(): number {
    const files = api.getFiles()
    const ids = api
      .getSceneElements()
      .flatMap((element) =>
        element.type === "image" && element.fileId ? [element.fileId] : [],
      )
    return [...new Set(ids)].reduce(
      (sum, id) => sum + (files[id]?.dataURL.length ?? 0),
      0,
    )
  }

  /** Puts files in the drawing, around `at` in the page or in its middle. */
  async function place(
    items: readonly VaultItem[],
    at: { x: number; y: number } | undefined,
  ) {
    const state = api.getAppState()
    const { zoom, offsetLeft, offsetTop } = state
    const middle = viewportCoordsToSceneCoords(
      {
        clientX: at?.x ?? offsetLeft + state.width / 2,
        clientY: at?.y ?? offsetTop + state.height / 2,
      },
      state,
    )
    // As large as it is, but for one that would fill what is in view.
    const share = 0.5 / Math.min(2, Math.ceil(Math.sqrt(items.length)))
    const most = {
      width: (state.width * share) / zoom.value,
      height: (state.height * share) / zoom.value,
    }
    const added = items.reduce(
      (sum, item) =>
        sum + ("picture" in item ? item.picture.dataURL.length : 0),
      0,
    )
    if (added > 0 && copiesSize() + added > MOST_COPIES)
      throw new Error("the images in the drawing would take too much space")
    const failed: string[] = []
    let hasHash = false
    const made: { size: Size; make(x: number, y: number): SceneElement }[] = []
    for (const item of items) {
      if ("link" in item) {
        const link = linkTo(item.link)
        if (link === undefined) hasHash = true
        else {
          const name = nameOf(item.link)
          const make = (x: number, y: number) =>
            linkedText(name, link, { x, y })
          made.push({ size: make(0, 0), make })
        }
        continue
      }
      const { file, dataURL } = item.picture
      if (file.includes("#")) {
        hasHash = true
        continue
      }
      let image: DrawnImage
      try {
        image = await readImage(dataURL)
      } catch (cause) {
        const why = cause instanceof Error ? cause.message : String(cause)
        failed.push(`${file.slice(file.lastIndexOf("/") + 1)}: ${why}.`)
        continue
      }
      const scale = Math.min(
        1,
        most.width / image.width,
        most.height / image.height,
      )
      const size = { width: image.width * scale, height: image.height * scale }
      made.push({
        size,
        make(x, y) {
          const [element] = convertToExcalidrawElements([
            {
              type: "image",
              fileId: fileOf(file, image) as never,
              status: "saved",
              x,
              y,
              ...size,
              customData: withPictureFile(undefined, file),
            },
          ])
          if (!element) throw new Error("The picture could not be made.")
          return element
        },
      })
    }
    if (stopped) throw new Error("The drawing was closed meanwhile.")
    const problems = [...(hasHash ? [NO_HASH] : []), ...failed]
    if (problems.length > 0)
      api.setToast({ message: problems.join("\n"), closable: true })
    if (made.length === 0) return
    const places = gridPlaces(
      made.map(({ size }) => size),
      middle,
    )
    const placed = made.map(({ make }, index) => {
      const { x, y } = places[index]!
      return make(x, y)
    })
    api.setActiveTool({ type: "selection" })
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...placed],
      appState: {
        selectedElementIds: Object.fromEntries(
          placed.map(({ id }) => [id, true as const]),
        ),
        selectedGroupIds: {},
        editingGroupId: null,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
  }

  const next = <T>(run: () => Promise<T>) => {
    const result = queue.then(run)
    queue = result.catch(() => {})
    return result
  }
  const onMessage = ({ source, data }: MessageEvent) => {
    if (source !== parent) return
    if (data?.event === "files.vault") onVault()
    if (data?.event === "pictures.show") void next(() => show(data.pictures))
    if (data?.event !== "files.place") return
    const answer = (error?: string) =>
      parent.postMessage(
        {
          rocky: 1,
          event: "files.placed",
          requestId: data.requestId,
          ...(error === undefined ? {} : { error }),
        },
        "*",
      )
    next(() => place(data.items, data.at)).then(
      () => answer(),
      (cause: unknown) =>
        answer(cause instanceof Error ? cause.message : String(cause)),
    )
  }
  const stopHearing = api.onChange(refresh)
  window.addEventListener("message", onMessage)
  parent.postMessage({ rocky: 1, event: "files.ready" }, "*")
  return () => {
    stopped = true
    stopHearing()
    window.removeEventListener("message", onMessage)
  }
}
