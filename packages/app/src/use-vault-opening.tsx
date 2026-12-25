import { type VaultRef, vaultName } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { toast } from "@rocky/ui/components/sonner"
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"

import { LOADING_DELAY_MS } from "./tab-state.tsx"
import type { Start } from "./use-start.ts"

export type VaultOpening = {
  /** A vault opens, or the open one closes. */
  changing: boolean
  /** The same, for what cannot wait for the next render. */
  changingNow: RefObject<boolean>
  /** The app is out of use: a vault opens or closes, or Rocky is starting. */
  outOfUse: boolean
  /** The vault that is opening, or did last. */
  vault: RefObject<VaultRef | undefined>
  /** A vault, which is `vault`, starts to open or the open one to close. */
  changed: (changing: boolean, vault?: VaultRef) => void
  /** `message` is why the vault did not open. */
  failed: (message: string) => void
}

/**
 * Tells of a vault that takes noticeably long to open or close, and of one that
 * could not be opened. `onLeave` gives up on the vault Rocky starts on.
 */
export function useVaultOpening({
  open,
  start,
  onLeave,
}: {
  /** The vault that is open. */
  open: VaultRef | undefined
  start: Start
  onLeave: () => void
}): VaultOpening {
  const [messages] = useState(openingMessages)
  const [changing, setChanging] = useState(false)
  const changingNow = useRef(false)
  const vault = useRef<VaultRef>(undefined)
  const outOfUse = changing || start.starting

  const leave = useEffectEvent(onLeave)
  useEffect(() => {
    if (start.slow) messages.offerWayOut(() => leave())
  }, [messages, start.slow])
  useEffect(() => {
    if (!outOfUse) messages.end()
  }, [messages, outOfUse])
  useEffect(() => messages.clear, [messages])

  return {
    changing,
    changingNow,
    outOfUse,
    vault,
    changed: useCallback(
      (next, opening) => {
        changingNow.current = next
        setChanging(next)
        if (!next) return
        if (opening) vault.current = opening
        const name = opening ?? open
        messages.begin(
          `${opening ? "Opening" : "Closing"} ${name ? vaultName(name) : "vault"}…`,
        )
      },
      [messages, open],
    ),
    failed: messages.fail,
  }
}

/** The one toast about a vault that opens: first the wait, then a failure. */
function openingMessages() {
  let text = "Opening vault…"
  let wayOut: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiting: string | number | undefined
  let failure: string | number | undefined

  function show() {
    waiting = toast.loading(text, {
      id: waiting,
      // It goes when the wait is over; until then it has the way out.
      dismissible: false,
      action: wayOut && (
        <Button variant="outline" size="sm" onClick={wayOut}>
          Choose another vault
        </Button>
      ),
    })
  }
  function dismissFailure() {
    if (failure !== undefined) toast.dismiss(failure)
    failure = undefined
  }
  function end() {
    clearTimeout(timer)
    if (waiting !== undefined) toast.dismiss(waiting)
    waiting = undefined
    wayOut = undefined
  }

  return {
    begin(next: string) {
      dismissFailure()
      text = next
      clearTimeout(timer)
      if (waiting === undefined) timer = setTimeout(show, LOADING_DELAY_MS)
      else show()
    },
    offerWayOut(leave: () => void) {
      wayOut = leave
      clearTimeout(timer)
      show()
    },
    fail(message: string) {
      clearTimeout(timer)
      failure = toast.error(message, {
        id: waiting,
        // Those of the toast it takes the place of would stay.
        dismissible: true,
        action: undefined,
        closeButton: true,
        duration: Infinity,
      })
      waiting = undefined
    },
    end,
    clear() {
      end()
      dismissFailure()
    },
  }
}
