/** How long the keys of the picker wait for a page that does not answer. */
const PAGE_ANSWERS_MS = 300

/**
 * How long the picker may take to open for the keys from before to be meant for
 * it. The page decides when it opens: with no limit, one could gather a name
 * and an Enter typed for something else, and have a file picked with them.
 */
const OPENS_MS = 1000

/**
 * Hands the link picker the keys that the page asking for it heard before the
 * picker had the focus. They come as messages, so some are still under way when
 * the picker hears its own first keys: those wait, to come after them.
 */
export function createFrameKeys() {
  // What the page heard before there was a picker.
  let early: string[] = []
  let askedAt = 0
  // Whether the page may still have sent keys.
  let isSending = false
  let press: ((key: string) => void) | undefined
  let own: string[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  function onKeyDown(event: KeyboardEvent) {
    if (!event.isTrusted) return
    // The browser's own shortcuts, and keys an input method is using.
    const types = event.getModifierState("AltGraph")
    if ((event.ctrlKey || event.metaKey) && !types) return
    if (event.isComposing || ["Dead", "Process"].includes(event.key)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    // One held down since before is not meant for the picker.
    if (event.key !== "Enter" || !event.repeat) own.push(event.key)
  }
  function stopWaiting() {
    clearTimeout(timer)
    timer = undefined
    window.removeEventListener("keydown", onKeyDown, true)
  }

  function sent() {
    isSending = false
    if (timer === undefined) return
    stopWaiting()
    for (const key of own.splice(0)) press?.(key)
  }

  return {
    /** The page asks for the picker, and keeps the keys for it from now on. */
    asked() {
      early = []
      askedAt = performance.now()
      isSending = true
    },
    /** The page heard `key`. */
    heard(key: string) {
      if (press) press(key)
      else early.push(key)
    },
    /** The page keeps no more keys, and has sent all it had. */
    sent,
    /** The picker has the focus. */
    ready(pressInPicker: (key: string) => void) {
      press = pressInPicker
      if (performance.now() - askedAt > OPENS_MS) early = []
      for (const key of early.splice(0)) press(key)
      if (!isSending || timer !== undefined) return
      window.addEventListener("keydown", onKeyDown, true)
      timer = setTimeout(sent, PAGE_ANSWERS_MS)
    },
    /** The picker or the page is gone. */
    over() {
      stopWaiting()
      early = []
      own = []
      isSending = false
      press = undefined
    },
  }
}
