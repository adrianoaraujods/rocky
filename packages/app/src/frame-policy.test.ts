import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { expect, it } from "vitest"

// The server serves the web app's page, and Tauri the same one on Linux and
// Android; a shell without the policy would let a plugin's frame go anywhere.
it.each(["web", "tauri"])(
  "the page of apps/%s lets no frame show another page",
  (shell) => {
    const html = readFileSync(
      resolve(import.meta.dirname, `../../../apps/${shell}/index.html`),
      "utf8",
    )
    const page = new DOMParser().parseFromString(html, "text/html")
    const policy = page.head
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute("content")
    expect(policy).toBe("frame-src 'none'; object-src 'none'")
  },
)
