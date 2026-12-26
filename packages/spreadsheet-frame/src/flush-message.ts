/** Handle a close-time flush request from the embedding host. */
export function handleFlushMessage(
  event: MessageEvent,
  parent: Window,
  flush: () => Promise<void>,
): void {
  const message: unknown = event.data
  if (event.source !== parent || !message || typeof message !== "object") return
  const request = message as Record<string, unknown>
  if (
    request.rocky !== 1 ||
    request.event !== "drawing.flush" ||
    typeof request.requestId !== "string" ||
    request.requestId.length === 0
  )
    return
  const requestId = request.requestId
  void flush().then(
    () =>
      parent.postMessage(
        { rocky: 1, event: "drawing.flushed", requestId },
        "*",
      ),
    (cause: unknown) =>
      parent.postMessage(
        {
          rocky: 1,
          event: "drawing.flushed",
          requestId,
          error: cause instanceof Error ? cause.message : String(cause),
        },
        "*",
      ),
  )
}

/**
 * Tells the host that this page saves on request, so it asks before it removes
 * the frame. Sent once the page listens for `drawing.flush`.
 */
export function announceFlushable(parent: Window): void {
  parent.postMessage({ rocky: 1, event: "drawing.flushable" }, "*")
}

/** What a page tells its host about the edits it holds. */
export type Saves = {
  /** Whether it holds edits that are not in its file. */
  unsaved: boolean
  /**
   * False while those may be no edits of the user's, such as a formula worked
   * out as the file opened.
   */
  edited?: boolean
  /** Why the last save failed, while its edits are still only there. */
  error?: string
}

/** Tells the host of the page's saves, when what it knew is no longer so. */
export function savesReporter(
  parent: Window,
): (change: Partial<Saves>) => void {
  let known: Saves = { unsaved: false }
  return (change) => {
    const { unsaved, edited, error } = { ...known, ...change }
    if (
      unsaved === known.unsaved &&
      edited === known.edited &&
      error === known.error
    )
      return
    known = { unsaved, edited, error }
    parent.postMessage(
      { rocky: 1, event: "drawing.saves", unsaved, edited, error },
      "*",
    )
  }
}
