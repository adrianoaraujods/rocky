import { describe, expect, it, vi } from "vitest"

import { openDrawingLink } from "./drawing-link.ts"

/** What opening `link` does: a note followed, a web page, or a click. */
function open(link: string, keys = {}, webTaken = true) {
  const follow =
    vi.fn<(target: string, place: object, beside: boolean) => void>()
  const openWeb = vi.fn<(url: string, system: boolean) => boolean>(
    () => webTaken,
  )
  const clicked: string[] = []
  const click = (event: Event) => {
    event.preventDefault()
    const { href, target, rel } = event.target as HTMLAnchorElement
    clicked.push(`${href} ${target} ${rel}`)
  }
  document.addEventListener("click", click)
  openDrawingLink(
    {
      link,
      beside: false,
      system: false,
      place: document.body,
      ...keys,
    },
    { follow, openWeb },
  )
  document.removeEventListener("click", click)
  return {
    followed: follow.mock.calls.map(([target, , beside]) => [target, beside]),
    web: openWeb.mock.calls,
    clicked,
  }
}
const nothing = { followed: [], web: [], clicked: [] }

describe("a link in a drawing", () => {
  it.each([
    ["[[Ideas]]", "Ideas"],
    ["[[Work/Ideas#Next|the text]]", "Work/Ideas#Next"],
    [" [[100% done]] ", "100% done"],
    ["[[Ideas]] [[Plan]]", "Ideas"],
    ["../Other%20note.md", "../Other note.md"],
    ["Ideas.md#Next", "Ideas.md#Next"],
    ["//example.com/x", "//example.com/x"],
  ])("to the vault is followed: %s", (link, target) => {
    expect(open(link)).toEqual({ ...nothing, followed: [[target, false]] })
    expect(open(link, { beside: true }).followed).toEqual([[target, true]])
  })

  it("to the web opens as in a note", () => {
    const url = "https://example.com/a"
    expect(open(url)).toEqual({ ...nothing, web: [[url, false]] })
    expect(open(url, { system: true }).web).toEqual([[url, true]])
    expect(open(url, { beside: true }).web).toEqual([[url, true]])
    expect(open(url, {}, false).clicked).toEqual([
      `${url} _blank noopener noreferrer`,
    ])
    expect(document.querySelector("a")).toBeNull()
    expect(open("mailto:a@example.com")).toEqual({
      ...nothing,
      clicked: ["mailto:a@example.com _blank noopener noreferrer"],
    })
  })

  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "[[javascript:alert(1)]]",
    "data:text/html,x",
    "file:///etc/passwd",
    "obsidian://open?vault=x",
    "about:blank",
    "",
    "[[]]",
  ])("is refused when it is %j", (link) => {
    expect(open(link)).toEqual(nothing)
  })

  it("never becomes an address when a scheme hides behind a control character", () => {
    const { web, clicked } = open("java\nscript:alert(1)")
    expect([web, clicked]).toEqual([[], []])
  })
})
