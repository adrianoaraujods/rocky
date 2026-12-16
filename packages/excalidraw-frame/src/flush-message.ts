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
