import type { Client } from "@rocky/client"
import { useCallback, useEffect, useRef, useState } from "react"

/** How long the vault Rocky starts on may take before the user can leave it. */
const SLOW_MS = 5000

export type Start = {
  /**
   * Until the vault that was open when Rocky was last closed is open again, or
   * there turns out to be none. Nothing shows, so that the picker doesn't flash.
   */
  starting: boolean
  /**
   * It takes long: a folder may never answer, as on a drive that is away, so
   * the user can leave it for the picker.
   */
  slow: boolean
  /** Whether the user did. */
  left: () => boolean
  leave: () => void
  end: () => void
}

/** Rocky's start on the vault that `client` remembers as the last one. */
export function useStart(client: Client | undefined): Start {
  const [starting, setStarting] = useState(
    () => client?.lastVault !== undefined,
  )
  const [late, setLate] = useState(false)
  const wasLeft = useRef(false)
  useEffect(() => {
    if (!starting) return
    const timer = setTimeout(() => setLate(true), SLOW_MS)
    return () => clearTimeout(timer)
  }, [starting])
  return {
    starting,
    slow: starting && late,
    left: useCallback(() => wasLeft.current, []),
    leave: () => {
      wasLeft.current = true
      setStarting(false)
    },
    end: () => setStarting(false),
  }
}
