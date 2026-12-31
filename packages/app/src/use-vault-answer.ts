import type { VaultRef } from "@rocky/client"
import { useEffect, useRef, useState } from "react"

/**
 * What `read` says of the open vault, read while something wants it and again
 * whenever `revision` changes; nothing until then. `want` has it read until its
 * result runs. A `read` that fails leaves what is known: `what` names it in the
 * console, and it is asked again with the next change.
 */
export function useVaultAnswer<T>(
  vault: VaultRef | undefined,
  revision: string | number,
  what: string,
  read: (() => Promise<T>) | undefined,
): { answer: T | undefined; want: () => () => void } {
  const [wanting, setWanting] = useState(0)
  const [known, setKnown] = useState<{ vault: VaultRef; answer: T }>()
  const latest = useRef(read)
  useEffect(() => {
    latest.current = read
  })
  const wanted = wanting > 0
  const readable = read !== undefined
  useEffect(() => {
    if (!readable || !vault || !wanted) return
    let stale = false
    latest.current?.().then(
      (answer) => {
        if (!stale) setKnown({ vault, answer })
      },
      (cause: unknown) =>
        console.warn(`${what} could not be listed: ${String(cause)}`),
    )
    return () => {
      stale = true
    }
    // A new revision means the vault changed, so what was read may be old.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [readable, vault, revision, wanted, what])
  const [want] = useState(() => () => {
    setWanting((count) => count + 1)
    return () => setWanting((count) => count - 1)
  })
  return { answer: known?.vault === vault ? known?.answer : undefined, want }
}
