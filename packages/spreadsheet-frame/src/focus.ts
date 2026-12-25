/**
 * Univer moves the focus into its cell editor when it starts, and after some
 * commands, even while the user is typing elsewhere in Rocky: a name field
 * would lose the focus, and close. Until the user comes to this page (a press,
 * or the focus arriving) such a move waits, and is made when they do.
 */
export function waitForUserToFocus(page: Window & typeof globalThis): void {
  const { document } = page
  const element = page.HTMLElement.prototype
  const focus = element.focus
  let here = document.hasFocus()
  let wanted: { element: HTMLElement; options?: FocusOptions } | undefined
  element.focus = function (options) {
    if (here) focus.call(this, options)
    else wanted = { element: this, ...(options ? { options } : {}) }
  }
  // A press comes before the focus it brings.
  page.addEventListener("pointerdown", () => (here = true), true)
  page.addEventListener("focus", (event) => {
    if (event.target !== page) return
    here = true
    const late = wanted
    wanted = undefined
    if (late && document.activeElement === document.body)
      focus.call(late.element, late.options)
  })
  page.addEventListener("blur", (event) => {
    if (event.target === page) here = false
  })
}
