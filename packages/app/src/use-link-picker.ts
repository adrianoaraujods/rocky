import type { Client, Heading } from "@rocky/client"
import { type RefObject, useCallback, useEffect, useState } from "react"

import { vaultTargetOf } from "./drawing-link.ts"
import type { LinkState, PickedLink } from "./frame-api.ts"
import { flattenFiles, type LinkFile } from "./link-picker-dialog.tsx"
import { relativePath } from "./paths.ts"

/** What the link picker was opened for. */
export type PickerRequest = {
  /** False when a heading cannot be linked to. */
  headings?: boolean
  /** Makes the link; the picker stays until it is made. */
  pick(path: string, heading?: Heading): Promise<void>
  /** The picker is gone, whether something was picked or not. */
  closed?(): void
}

/**
 * The link picker, one for the whole window, and what the pages of plugins ask
 * about links. `clientRef` holds the open vault's client.
 */
export function useLinkPicker(
  clientRef: RefObject<Client | undefined>,
  setNotice: (notice: string) => void,
) {
  const [picker, setPicker] = useState<{
    request: PickerRequest
    files?: LinkFile[]
  }>()
  const pickerRequest = picker?.request
  useEffect(() => () => pickerRequest?.closed?.(), [pickerRequest])

  /** Closes the picker, unless it is open for something else by now. */
  const closeOf = useCallback(
    (request: PickerRequest | undefined) =>
      setPicker((prev) => (prev?.request === request ? undefined : prev)),
    [],
  )
  const openPicker = useCallback(
    (request: PickerRequest) => {
      const current = clientRef.current
      if (!current) {
        request.closed?.()
        return
      }
      setPicker({ request })
      void current.tree().then(
        (tree) =>
          setPicker((prev) =>
            prev?.request === request
              ? { request, files: flattenFiles(tree) }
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
  const closePicker = useCallback(() => setPicker(undefined), [])

  /** The user picked a file, or a heading in it, in the link picker. */
  async function pickLink(path: string, heading?: Heading) {
    const request = picker?.request
    try {
      await request?.pick(path, heading)
    } catch (cause) {
      setNotice(`The link could not be made: ${String(cause)}`)
    } finally {
      closeOf(request)
    }
  }

  /**
   * Has the user choose what to link to from a plugin's page, which shows the
   * file at `from` ("" for a tool). The page is told of the choice alone.
   */
  function pickFrameLink(
    from: string,
    signal: AbortSignal,
  ): Promise<PickedLink | null> {
    return new Promise((resolve) => {
      let picked: PickedLink | null = null
      const request: PickerRequest = {
        async pick(path, heading) {
          const current = clientRef.current
          if (!current) throw new Error("no vault is open")
          picked = {
            target: await current.linkTarget(from, path),
            path: relativePath(from, path),
            ...(heading ? { heading: heading.label ?? heading.text } : {}),
            name: path
              .slice(path.lastIndexOf("/") + 1)
              .replace(/\.(typ|md|excalidraw)$/, ""),
          }
        },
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
    pickFrameLink,
    frameLinkStates,
  }
}
