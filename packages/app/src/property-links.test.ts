import { renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import {
  listItems,
  type PropertyLinks,
  propertyPieces,
  useFollowedAfter,
} from "./property-links.ts"

const items = (text: string, whole: string[] = []) =>
  listItems(text, whole).map(({ from, to }) => text.slice(from, to))
/** The pieces of a value: its text, and `label -> target` for a link. */
const pieces = (key: string, text: string, list = false) =>
  propertyPieces(key, text, list ? listItems(text, []) : undefined).map(
    (piece) =>
      typeof piece === "string" ? piece : `${piece.label} -> ${piece.target}`,
  )

describe("the links in a property", () => {
  it("shows each link where it is in the text", () => {
    expect(
      pieces("up", "see [[Ideas]], [[Plan#Next|the plan]] and [[#Here]]."),
    ).toEqual([
      "see ",
      "Ideas -> Ideas",
      ", ",
      "the plan -> Plan#Next",
      " and ",
      "Here -> #Here",
      ".",
    ])
    expect(pieces("up", "[[Ideas#Next]]")).toEqual([
      "Ideas > Next -> Ideas#Next",
    ])
  })

  it("reads brackets as the vault core does", () => {
    // `property_links.rs`: the innermost are the link, and one never closed or
    // empty is none.
    expect(pieces("up", "[[a [[Rome]] [[]] [[Open")).toEqual([
      "[[a ",
      "Rome -> Rome",
      " [[]] [[Open",
    ])
  })

  it("links web addresses without the punctuation after them", () => {
    expect(
      pieces("site", "https://a.example/b_(c), (http://d.example/?q=1)."),
    ).toEqual([
      "https://a.example/b_(c) -> https://a.example/b_(c)",
      ", (",
      "http://d.example/?q=1 -> http://d.example/?q=1",
      ").",
    ])
    expect(pieces("site", "javascript:alert(1) [[file:///etc]]")).toEqual([
      "javascript:alert(1) [[file:///etc]]",
    ])
  })

  it("links each entry of parents, and no other plain text", () => {
    expect(pieces("parents", "Work, /Home/Trip.typ, [[Rome]]", true)).toEqual([
      "Work -> Work",
      ", ",
      "/Home/Trip.typ -> /Home/Trip.typ",
      ", ",
      "Rome -> Rome",
    ])
    expect(pieces("tags", "Work, trip", true)).toEqual(["Work, trip"])
  })
})

describe("the items of a list", () => {
  it("are parted by commas, but not those of a link", () => {
    expect(items(" a,, [[Rome, Italy|x, y]] ,b, ")).toEqual([
      "a",
      "[[Rome, Italy|x, y]]",
      "b",
    ])
    expect(items("[[a, b")).toEqual(["[[a", "b"])
  })

  it("keep the commas of an item that was there", () => {
    expect(items("Rome, Italy, Rome, Italy too", ["Rome, Italy"])).toEqual([
      "Rome, Italy",
      "Rome",
      "Italy too",
    ])
  })

  it("are those there before, when the text can be read in two ways", () => {
    const had = ["Rome", "Italy", "Rome, Italy"]
    expect(items("Rome, Italy, x, Rome, Italy", had)).toEqual([
      "Rome",
      "Italy",
      "x",
      "Rome, Italy",
    ])
    expect(items("a, b, c", ["a", "a, b"])).toEqual(["a, b", "c"])
  })

  it("are found at once in a long list", () => {
    const had = Array.from({ length: 400 }, (_, at) =>
      at % 2 ? "Rome" : "Rome, Italy",
    )
    expect(items(`${had.join(", ")}, new`, had)).toEqual([...had, "new"])
  })
})

/** A write under way, to end as the test says. */
function deferred() {
  let end: ((cause?: Error) => void) | undefined
  const promise = new Promise<void>((done, fail) => {
    end = (cause) => (cause ? fail(cause) : done())
  })
  return { promise, end: (cause?: Error) => end?.(cause) }
}

describe("a link followed while an edit is written", () => {
  it("waits for the edit, and stays when it could not be written", async () => {
    const opened: string[] = []
    const links: PropertyLinks = {
      resolve: async () => "resolved",
      follow: ({ target }) => opened.push(target),
      openWeb: (url) => opened.push(url) > 0,
      watch: () => () => {},
    }
    const { result } = renderHook(() => useFollowedAfter(links))
    const click = () => {
      const link = { kind: "vault", target: "Ideas", label: "Ideas" } as const
      result.current.links?.follow(link, document.body, false)
      expect(result.current.links?.openWeb("https://x.example", false)).toBe(
        true,
      )
    }

    const written = deferred()
    result.current.track(written.promise)
    click()
    expect(opened).toEqual([])
    written.end()
    await waitFor(() => expect(opened).toEqual(["Ideas", "https://x.example"]))

    const refused = deferred()
    result.current.track(refused.promise)
    click()
    refused.end(new Error("disk full"))
    await new Promise((done) => setTimeout(done))
    expect(opened).toHaveLength(2)
  })
})
