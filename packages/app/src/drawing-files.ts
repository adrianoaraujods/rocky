import { type Client, toBase64, type VaultDelta } from "@rocky/client"
import {
  connectedFiles,
  MOST_COPIES,
  type VaultPicture,
} from "@rocky/excalidraw-frame/picture-file"
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import type { PickedLink } from "./frame-api.ts"
import { imageMimeType } from "./image-tab.tsx"
import type { DrawingPage } from "./plugin-frame.tsx"
import { messageOf } from "./tab-state.tsx"
import type { VaultWrites } from "./vault-writes.ts"

// Files of the vault in drawings (ADR-0038). The page of a drawing asks for
// none: the app reads what the user dropped or chose, and the images that the
// drawing's own file names. What it names may be anyone's words, so only an
// image that the vault's index has is read.

/** What the page is sent for a file to put in the drawing. */
export type VaultItem = { picture: VaultPicture } | { link: PickedLink }

/**
 * The most that the images of one drop, or one image, may take: the drawing has
 * copies of them, and each save writes all of it.
 */
export const LARGEST = 20 * 1024 * 1024
const TOO_LARGE = "a drawing takes 20 MB of images at a time"

/** The most files one drop puts in a drawing. */
const MOST_FILES = 100

type Files = Pick<Client, "readFile" | "resolveLink">

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

export const dataURLOf = (type: string, bytes: Uint8Array) =>
  `data:${type};base64,${toBase64(bytes)}`

/** Why the drawing keeps copies it has: `file` is too large, or all are. */
type LeftOut = (file: string | undefined) => void

/**
 * The images of the vault that `named`, as the drawing at `from` has them, are:
 * as many as a drawing may take. Whoever made the drawing chose how many it
 * names, so they are read one at a time.
 */
async function readPictures(
  named: readonly string[],
  from: string,
  client: Files,
  found?: (file: string, path: string | undefined) => void,
  leftOut?: LeftOut,
): Promise<VaultPicture[]> {
  const images = await Promise.all(
    named.map(async (file) => {
      const target = await client.resolveLink(from, file).catch(() => undefined)
      const path = target?.status === "resolved" ? target.path : undefined
      found?.(file, path)
      const type = path && imageMimeType(path)
      return type ? [{ file, path, type }] : []
    }),
  )
  const read: VaultPicture[] = []
  let size = 0
  for (const { file, path, type } of images.flat()) {
    // The drawing's own copy shows in place of one that cannot be read.
    const bytes = await client.readFile(path).catch(() => null)
    if (!bytes) continue
    if (bytes.length > LARGEST) {
      leftOut?.(file)
      continue
    }
    const dataURL = dataURLOf(type, bytes)
    size += dataURL.length
    if (size > MOST_COPIES) {
      leftOut?.(undefined)
      break
    }
    read.push({ file, dataURL })
  }
  return read
}

/** The pictures in the drawing `text` at `from`, as they are in the vault now. */
export const picturesOf = (text: string, from: string, client: Files) =>
  readPictures(connectedFiles(text), from, client)

/** What puts files of the vault in the drawing of a tab. */
export type DrawingVault = {
  client: Files & Pick<Client, "watchVault">
  writes: Pick<VaultWrites, "subscribe">
  /** The link to `path`, as the link picker makes it. */
  linkTo(path: string): Promise<PickedLink>
  /** Has the user choose an image; null when they choose none. */
  pickImage(): Promise<string | null>
  onNotice(message: string): void
}

/** What the page is sent for `path`, whose image may take `most` bytes. */
async function itemFor(
  path: string,
  vault: DrawingVault,
  most: number,
): Promise<{ item: VaultItem; size: number }> {
  const type = imageMimeType(path)
  if (!type) return { item: { link: await vault.linkTo(path) }, size: 0 }
  const bytes = await vault.client.readFile(path)
  if (!bytes) throw new Error("it is no longer in the vault")
  if (bytes.length > most) throw new Error(TOO_LARGE)
  const picture = { file: `/${path}`, dataURL: dataURLOf(type, bytes) }
  return { item: { picture }, size: bytes.length }
}

/** Whether what happened to the vault may have changed the file at `path`. */
const touches = ({ added, changed, removed }: VaultDelta, path: string) =>
  [...added, ...changed, ...removed].some(
    (one) => one === "" || path === one || path.startsWith(`${one}/`),
  )

/**
 * The files of the vault in the drawing that `page` shows, which is at
 * `drawingPath`.
 * Does nothing without a `vault`.
 */
export function useDrawingFiles(
  vault: DrawingVault | undefined,
  drawingPath: string,
  page: RefObject<DrawingPage | undefined>,
) {
  const live = useRef({ vault, path: drawingPath })
  useEffect(() => {
    live.current = { vault, path: drawingPath }
  })

  const [pictures] = useState(() => {
    // The images the drawing names, and where each is.
    let named = new Map<string, string | undefined>()
    // One after the other, so that an older picture never comes last.
    let queue: Promise<unknown> = Promise.resolve()
    /** Those the user was told of: `LeftOut`. */
    const told = new Set<string | undefined>()
    /** Runs `read`, which reads images and sends them, in its turn. */
    const inTurn = <T>(read: () => Promise<T>): Promise<T> => {
      const done = queue.then(read)
      queue = done.catch(() => {})
      return done
    }
    /** Sends the page those of the images that are `wanted`. */
    const send = (wanted: (file: string) => boolean) => {
      inTurn(() => sendNow(wanted)).catch((cause: unknown) => {
        console.warn(`A drawing's pictures were not renewed: ${String(cause)}`)
      })
    }
    async function sendNow(wanted: (file: string) => boolean) {
      const { vault: now, path: from } = live.current
      const files = [...named.keys()].filter(wanted)
      if (!now || files.length === 0) return
      const read = await readPictures(
        files,
        from,
        now.client,
        (file, at) => {
          if (named.has(file)) named.set(file, at)
        },
        (file) => {
          if (told.has(file)) return
          told.add(file)
          now.onNotice(
            file === undefined
              ? "The drawing keeps the copies it has of some images: a drawing takes 48 MB of images."
              : `The drawing keeps the copy it has of ${nameOf(file)}: ${TOO_LARGE}.`,
          )
        },
      )
      // One that opens now asks for them itself.
      if (read.length > 0) page.current?.showPictures(read)
    }
    return {
      inTurn,
      /** The page read or saved the drawing as `text`. */
      heard(text: string) {
        const before = named
        named = new Map(
          connectedFiles(text).map((file) => [file, before.get(file)]),
        )
        send((file) => !before.has(file))
      },
      sendAll: () => send(() => true),
      changed(delta: VaultDelta) {
        send((file) => {
          const at = named.get(file)
          return at === undefined ? delta.added.length > 0 : touches(delta, at)
        })
      },
    }
  })

  const client = vault?.client
  const writes = vault?.writes
  useEffect(() => {
    const stops = [
      client?.watchVault?.(pictures.changed),
      writes?.subscribe(pictures.changed),
    ]
    return () => {
      for (const stop of stops) stop?.()
    }
  }, [client, writes, pictures])

  /** Puts files in the drawing, where they were dropped or in its middle. */
  const place = useCallback(
    async (paths: readonly string[], at?: { x: number; y: number }) => {
      const { vault: now } = live.current
      if (!now) return
      const failed = (what: string, cause: unknown) =>
        `${what} could not be put in the drawing: ${messageOf(cause)}`
      if (paths.length > MOST_FILES) {
        now.onNotice(
          `A drawing takes ${MOST_FILES} files at a time, and there are ${paths.length}.`,
        )
        return
      }
      const problems: string[] = []
      // In turn with the images that change, so that what is read here never
      // comes after a newer one.
      await pictures.inTurn(async () => {
        const items: VaultItem[] = []
        let left = LARGEST
        for (const path of paths) {
          try {
            const { item, size } = await itemFor(path, now, left)
            items.push(item)
            left -= size
          } catch (cause) {
            problems.push(failed(nameOf(path), cause))
          }
        }
        if (items.length === 0) return
        try {
          if (!page.current) throw new Error("the drawing is no longer open")
          await page.current.placeFiles(items, at)
        } catch (cause) {
          const [only] = paths
          problems.push(
            failed(
              paths.length === 1 && only ? nameOf(only) : "The files",
              cause,
            ),
          )
        }
      })
      if (problems.length > 0) now.onNotice(problems.join("\n"))
    },
    [page, pictures],
  )

  const pick = useCallback(async () => {
    try {
      const path = await live.current.vault?.pickImage()
      if (path) await place([path])
    } catch (cause) {
      live.current.vault?.onNotice(
        `The image could not be put in the drawing: ${messageOf(cause)}`,
      )
    }
  }, [place])

  return useMemo(() => ({ pictures, place, pick }), [pictures, place, pick])
}
