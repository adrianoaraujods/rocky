import { htmlOf } from "@rocky/client"

let last: HTMLIFrameElement | undefined

/**
 * Opens the browser's dialog for printing with `page`, from a frame out of
 * sight in which no script can run. Resolves once the dialog is open, or
 * closed: browsers differ.
 */
export async function printInFrame(page: Document): Promise<void> {
  // A browser may still be reading the last one after its dialog.
  last?.remove()
  const frame = document.createElement("iframe")
  last = frame
  frame.setAttribute("sandbox", "allow-same-origin allow-modals")
  frame.title = "Page to print"
  frame.ariaHidden = "true"
  frame.tabIndex = -1
  // As wide as paper, and laid out: `display: none` would load no fonts.
  frame.style.cssText =
    "position:fixed;top:0;left:-10000px;width:21cm;height:29.7cm;border:0;visibility:hidden"
  frame.srcdoc = htmlOf(page)
  const loaded = new Promise((done) =>
    frame.addEventListener("load", done, { once: true }),
  )
  document.body.append(frame)
  await loaded
  const { contentDocument, contentWindow } = frame
  if (!contentDocument || !contentWindow)
    throw new Error("the page to print was closed")
  await contentDocument.fonts.ready
  // Chromium names the file by the title of the app's own page.
  const { title } = document
  document.title = page.title
  contentWindow.addEventListener("afterprint", () => {
    frame.remove()
    if (last === frame) last = undefined
  })
  try {
    contentWindow.print()
  } finally {
    document.title = title
  }
}
