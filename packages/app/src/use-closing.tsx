import type { WindowHost } from "@rocky/client"
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"

import { CloseWindowDialog } from "./close-window-dialog.tsx"
import { inTime, keptText } from "./tab-problems.ts"
import type { TabSaves } from "./use-tab-saves.ts"
import type { Peers } from "./windows/peers.ts"

type Reason = { tabId: string; text: string }

/** Why another window has edits that are not saved. */
const elsewhere = (text: string, at: number): Reason => ({
  tabId: `another window ${at}`,
  text,
})

/**
 * Closing the window, or the vault, which keeps to the rule for closing a tab:
 * what cannot be saved, or not yet, keeps it open, unless the user would rather
 * lose it. The main window closes the others too, so it asks for all of them.
 */
export function useClosing({
  saves: { anyUnsaved, enterFields, keep, saveAll },
  flushLayout,
  appWindow,
  peers,
  isMain,
}: {
  saves: TabSaves
  flushLayout: () => Promise<void>
  appWindow: WindowHost | undefined
  peers: Peers | undefined
  isMain: boolean
}): {
  /** Saves all this window has. Gives the reasons for what could not be. */
  saveWindow: () => Promise<Reason[]>
  /** Saves all that the other windows have, and asks if they may close. */
  othersMayClose: () => Promise<boolean>
  /** Runs `close`, which closes the window, once it may. */
  leave: (close: () => Promise<void>) => Promise<void>
  closeWindow: () => void
  dialog: ReactNode
} {
  // What closing would lose, while the user is asked about it.
  const [asked, setAsked] = useState<{
    reasons: Reason[]
    what: string
    decide: (close: boolean) => void
  }>()

  async function saveWindow(): Promise<Reason[]> {
    let stuck = await saveAll()
    // What was edited meanwhile, in a tab that was done sooner. A page that
    // goes on saying it has edits, though it saved each time, is not heard.
    for (let more = 0; more < 3; more++) {
      enterFields()
      if (stuck.length > 0 || !anyUnsaved()) break
      stuck = await saveAll()
    }
    keep(stuck)
    await inTime(flushLayout(), undefined)
    const texts = stuck.map((tab) => keptText(tab))
    return stuck.map(({ tabId }, at) => {
      const text = texts[at]
      const alike = texts.filter((one) => one === text).length > 1
      return { tabId, text: alike ? `${text} (${tabId})` : text }
    })
  }

  const saveOthers = async () =>
    isMain && peers ? (await peers.saveOthers()).map(elsewhere) : []

  /** Asks whether `what` closes although the edits of `reasons` are lost. */
  function mayLose(reasons: Reason[], what: string): Promise<boolean> {
    if (reasons.length === 0) return Promise.resolve(true)
    return new Promise((resolve) =>
      setAsked({ reasons, what, decide: resolve }),
    )
  }
  function decide(close: boolean) {
    setAsked(undefined)
    asked?.decide(close)
  }

  const closing = useRef(false)
  async function leave(close: () => Promise<void>) {
    if (closing.current) return
    closing.current = true
    let reasons: Reason[]
    try {
      // The others tell what their layout is before they answer.
      const others = await saveOthers()
      reasons = [...(await saveWindow()), ...others]
    } finally {
      closing.current = false
    }
    if (await mayLose(reasons, isMain ? "Rocky" : "this window")) await close()
  }
  const closeWindow = () => void leave(async () => appWindow?.close())
  const onAsk = useEffectEvent(closeWindow)
  useEffect(() => appWindow?.watchClose(() => onAsk()), [appWindow])

  return {
    saveWindow,
    othersMayClose: async () => mayLose(await saveOthers(), "the vault"),
    leave,
    closeWindow,
    dialog: (
      <CloseWindowDialog
        reasons={asked?.reasons}
        what={asked?.what}
        onKeepOpen={() => decide(false)}
        onClose={() => decide(true)}
      />
    ),
  }
}
