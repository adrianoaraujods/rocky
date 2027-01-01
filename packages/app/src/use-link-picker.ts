import type { Client, Heading } from "@rocky/client"
import { type RefObject, useCallback, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"

import { vaultTargetOf } from "./drawing-link.ts"
import type { DrawingVault } from "./drawing-files.ts"
import type {
  LinkState,
  PickedAddress,
  PickedLink,
  PickLinkOptions,
} from "./frame-api.ts"
import { offeredTree } from "./hidden-files.ts"
import { imageMimeType } from "./image-tab.tsx"
import { flattenFiles, type LinkFile } from "./link-picker-dialog.tsx"
import { noteName, relativePath } from "./paths.ts"
import { pressKey } from "./press-key.ts"

/** What the link picker was opened for. */
export type PickerRequest = {
  /** False when a heading cannot be linked to. */
  headings?: boolean
  /** Whether the file at a path is offered; all are when absent. */
  offers?(path: string): boolean
  /** What the picker is for, when that is not a link. */
  title?: string
  /**
   * Makes the link; the picker stays until it is made. The function it gives
   * puts the link in its place, and is not called if the picker closed first.
   */
  pick(path: string, heading?: Heading): Promise<() => void>
  /** Takes a web address, which can then be typed in place of a file. */
  pickAddress?(address: string): void
  /** The picker has the keyboard; `press` gives it a key pressed before. */
  ready?(press: (key: string) => void): void
  /** The picker is gone, whether something was picked or not. */
  closed?(): void
}

/**
 * The link picker, one for the whole window, and what the pages of plugins ask
 * about links. `clientRef` holds the open vault's client.
 */
export function useLinkPicker(
  clientRef: RefObject<Client | undefined>,
  writes: DrawingVault["writes"],
  setNotice: (notice: string) => void,
) {
  const [picker, setPicker] = useState<{
    request: PickerRequest
    files?: LinkFile[]
  }>()
  const pickerRequest = picker?.request
  useEffect(() => () => pickerRequest?.closed?.(), [pickerRequest])

  // The request the picker is open for, also before that is on the screen.
  const open = useRef<PickerRequest>(undefined)

  /** Closes the picker, unless it is open for something else by now. */
  const closeOf = useCallback((request: PickerRequest | undefined) => {
    if (open.current === request) open.current = undefined
    setPicker((prev) => (prev?.request === request ? undefined : prev))
  }, [])
  const openPicker = useCallback(
    (request: PickerRequest) => {
      const current = clientRef.current
      if (!current) {
        request.closed?.()
        return
      }
      open.current = request
      setPicker({ request })
      // Shown before the next key comes, which is the picker's. React may put
      // that off when it is asked outside its own events, as an editor does.
      queueMicrotask(() =>
        flushSync(() =>
          setPicker((prev) => (prev?.request === request ? { ...prev } : prev)),
        ),
      )
      void offeredTree(current).then(
        (tree) =>
          setPicker((prev) =>
            prev?.request === request
              ? {
                  request,
                  files: flattenFiles(tree).filter(
                    ({ path }) => request.offers?.(path) ?? true,
                  ),
                }
              : prev,
          ),
        (cause: unknown) => {
          closeOf(request)
          setNotice(`The vault's files could not be read: ${String(cause)}`)
        },
      )
    },
    [clientRef, setNotice, closeOf],
  )
  const closePicker = useCallback(() => {
    open.current = undefined
    setPicker(undefined)
  }, [])

  /** The picker has the keyboard. */
  function pickerReady() {
    const request = picker?.request
    request?.ready?.((key) => {
      if (open.current === request) pressKey(key)
    })
  }

  /** The headings of a file, for the picker to offer; none when it cannot. */
  const pickerHeadings =
    picker?.request.headings === false
      ? undefined
      : (path: string): Promise<Heading[]> =>
          clientRef.current?.noteHeadings(path) ?? Promise.resolve([])

  /** The user picked a file, or a heading in it, in the link picker. */
  async function pickLink(path: string, heading?: Heading) {
    const request = picker?.request
    try {
      const place = await request?.pick(path, heading)
      if (open.current === request) place?.()
    } catch (cause) {
      if (open.current === request)
        setNotice(`The link could not be made: ${String(cause)}`)
    } finally {
      closeOf(request)
    }
  }

  /** The user typed a web address in the link picker. */
  function pickAddress(address: string) {
    const request = picker?.request
    if (open.current === request) request?.pickAddress?.(address)
    closeOf(request)
  }

  /** What a page with the file at `from` is told of `path`, to link to it. */
  async function frameLinkTo(
    from: string,
    path: string,
    heading?: Heading,
  ): Promise<PickedLink> {
    const current = clientRef.current
    if (!current) throw new Error("no vault is open")
    return {
      target: await current.linkTarget(from, path),
      path: relativePath(from, path),
      ...(heading ? { heading: heading.label ?? heading.text } : {}),
      name: noteName(path.slice(path.lastIndexOf("/") + 1)),
    }
  }

  /** Has the user choose an image of the vault; null when they choose none. */
  const pickImage = (): Promise<string | null> =>
    new Promise((resolve) => {
      let picked: string | null = null
      openPicker({
        headings: false,
        offers: (path) => imageMimeType(path) !== undefined,
        title: "Insert image from vault",
        pick: async (path) => () => {
          picked = path
        },
        closed: () => resolve(picked),
      })
    })

  /**
   * Has the user choose what to link to from a plugin's page, which shows the
   * file at `from` ("" for a tool). The page is told of the choice alone.
   */
  function pickFrameLink(
    from: string,
    signal: AbortSignal,
    ready: PickerRequest["ready"],
    { addresses }: PickLinkOptions = { addresses: false },
  ): Promise<PickedLink | PickedAddress | null> {
    return new Promise((resolve) => {
      let picked: PickedLink | PickedAddress | null = null
      const request: PickerRequest = {
        async pick(path, heading) {
          const link = await frameLinkTo(from, path, heading)
          return () => {
            picked = link
          }
        },
        ...(addresses
          ? { pickAddress: (address: string) => void (picked = { address }) }
          : {}),
        ready,
        // Not before: the dialog would take the focus back from the page.
        closed: () => resolve(picked),
      }
      openPicker(request)
      signal.addEventListener("abort", () => {
        resolve(null)
        closeOf(request)
      })
    })
  }

  /** What puts files of the vault in the drawing at `from`. */
  const vaultFor = (client: Client, from: string): DrawingVault => ({
    client,
    writes,
    linkTo: (path) => frameLinkTo(from, path),
    pickImage,
    onNotice: setNotice,
  })

  /** What the links of a plugin's page with the file at `from` lead to. */
  async function frameLinkStates(
    from: string,
    links: string[],
  ): Promise<LinkState[]> {
    const current = clientRef.current
    if (!current) throw new Error("no vault is open")
    return Promise.all(
      links.map(async (link) => {
        const target = vaultTargetOf(link)
        return target === undefined
          ? null
          : (await current.resolveLink(from, target)).status
      }),
    )
  }

  return {
    picker,
    openPicker,
    closePicker,
    pickLink,
    pickAddress,
    pickerHeadings,
    pickerReady,
    pickFrameLink,
    frameLinkStates,
    vaultFor,
  }
}
