import { expect, it } from "vitest"

import { sanitizeUrl } from "./sanitize-url.ts"

// Excalidraw escapes the quotes of a link before it asks.
const loaded = (link: string) => sanitizeUrl(link.replaceAll('"', "&quot;"))

it("leaves links as the file has them", () => {
  for (const link of [
    "[[Ideas]]",
    '[[The "big" plan#Next|it]]',
    "[[data#Sources: two]]",
    "[[javascript: the good parts]]",
    "[[👨‍👩‍👧 family]]",
    "../Other%20note.md",
    "https://example.com/?q=a:b",
    "mailto:me@example.com",
  ])
    expect(loaded(link)).toBe(link)
})

it("lets no script through, however it is written", () => {
  for (const link of [
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\nscript:alert(1)",
    "\u0001java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:x",
  ])
    expect(loaded(link)).toBe("about:blank")
})
