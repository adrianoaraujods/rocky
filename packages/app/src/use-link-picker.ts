import type { Client, Heading } from "@rocky/client"
import { type RefObject, useCallback, useEffect, useState } from "react"

import { flattenFiles, type LinkFile } from "./link-picker-dialog.tsx"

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
 * The link picker, one for the whole window. `clientRef` holds the open vault's
 * client.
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

  return {
    picker,
    openPicker,
    closePicker,
    pickLink,
  }
}
