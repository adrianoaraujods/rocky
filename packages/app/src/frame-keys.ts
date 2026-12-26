/** How long the keys of the picker wait for a page that does not answer. */
const PAGE_ANSWERS_MS = 300

/**
 * Hands the link picker the keys that the page asking for it heard before the
 * picker had the focus. They come as messages, so some are still under way when
 * the picker hears its own first keys: those wait, to come after them.
 */
export function createFrameKeys() {
  // What the page heard before there was a picker.
  let early: string[] = []
  // Whether the page may still have sent keys.
  let isSending = false
  let press: ((key: string) => void) | undefined
  let own: string[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  function onKeyDown(event: KeyboardEvent) {
    // The browser's own shortcuts, and keys an input method is using.
    if (event.ctrlKey || event.metaKey || event.isComposing) return
    if (!event.isTrusted) return
    event.preventDefault()
    event.stopImmediatePropagation()
    own.push(event.key)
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
