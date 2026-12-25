import { describe, expect, it } from "vitest"

import { listItems, propertyPieces } from "./property-links.ts"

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
})
