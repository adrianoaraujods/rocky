import { exportToSvg } from "@excalidraw/excalidraw"

import { parseDrawing, type SceneData } from "./drawing.ts"
import { mimeTypeOf, readImage } from "./image.ts"
import { pictureFileOf, refitted, type VaultPicture } from "./picture-file.ts"
import { replaced, type SceneElement } from "./scene.ts"

// Pictures of drawings, for the places that show one without its editor: the
// host opens this page out of sight and asks for them by message.

/** The page has no network, and Excalidraw fetches its inlined fonts. */
function serveDataUrls() {
  const load = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const data =
      typeof input === "string" && /^data:[^,]*;base64,(.*)$/s.exec(input)?.[1]
    return data
      ? new Response(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
      : load(input, init)
  }
}

async function picture(
  { elements, appState, files }: SceneData,
  dark: boolean,
): Promise<string> {
  const background = appState?.viewBackgroundColor
  const svg = await exportToSvg({
    // oxlint-disable-next-line typescript/no-explicit-any
    elements: elements as any,
    appState: {
      ...appState,
      // White is the page's own colour, whichever that is.
      exportBackground:
        typeof background === "string" &&
        !/^(#fff|#ffffff|white|transparent)$/i.test(background),
      exportWithDarkMode: dark,
    },
    // oxlint-disable-next-line typescript/no-explicit-any
    files: (files ?? null) as any,
    exportPadding: 8,
  })
  // The host inverts the dark one: WebKit has no such filter inside an image.
  svg.removeAttribute("filter")
  return new XMLSerializer().serializeToString(svg)
}

/** `scene` with pictures of the vault as they are `current` in place of its copies. */
async function withVaultPictures(
  scene: SceneData,
  current: readonly VaultPicture[],
): Promise<SceneData> {
  let elements = (scene.elements ?? []) as readonly SceneElement[]
  const files = { ...scene.files }
  for (const [index, { file, dataURL }] of current.entries()) {
    // The copy stays for one that cannot be shown.
    const image = await readImage(dataURL).catch(() => undefined)
    if (!image) continue
    const id = `vault-${index}`
    files[id] = {
      id,
      dataURL: image.dataURL,
      mimeType: mimeTypeOf(image.dataURL),
      created: 0,
    }
    for (const element of elements) {
      if (element.type !== "image" || pictureFileOf(element) !== file) continue
      const copy = scene.files?.[element.fileId ?? ""] as
        | { dataURL?: unknown }
        | undefined
      const before =
        typeof copy?.dataURL === "string"
          ? await readImage(copy.dataURL).catch(() => undefined)
          : undefined
      const next = {
        ...refitted(element, before, image),
        fileId: id as NonNullable<typeof element.fileId>,
        status: "saved" as const,
      }
      elements = replaced(elements, element, next)
    }
  }
  return { ...scene, elements, files }
}

/** A drawing as pictures for a light and a dark page, unless it is empty. */
async function pictures(text: string, fromVault: readonly VaultPicture[]) {
  const written = parseDrawing(text)
  const scene = written && (await withVaultPictures(written, fromVault))
  const elements = (scene?.elements ?? []).filter(
    (one) => !(one as { isDeleted?: boolean }).isDeleted,
  )
  if (elements.length === 0) return { empty: true }
  const shown = { ...scene, elements }
  const [light, dark] = await Promise.all([
    picture(shown, false),
    picture(shown, true),
  ])
  return { light, dark }
}

/** Answers the host's `picture.export` requests, and says that it does. */
export function servePictures(parent: Window) {
  serveDataUrls()
  window.addEventListener("message", ({ source, data }: MessageEvent) => {
    if (
      source !== parent ||
      data?.event !== "picture.export" ||
      typeof data.text !== "string"
    )
      return
    const answer = (result: object) =>
      parent.postMessage(
        {
          rocky: 1,
          event: "picture.exported",
          requestId: data.requestId,
          ...result,
        },
        "*",
      )
    pictures(data.text, data.pictures ?? []).then(answer, (cause: unknown) =>
      answer({ error: cause instanceof Error ? cause.message : String(cause) }),
    )
  })
  parent.postMessage({ rocky: 1, event: "picture.exports" }, "*")
}
