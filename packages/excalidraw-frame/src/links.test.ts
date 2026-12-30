import { describe, expect, it } from "vitest"

import { linkTo, typedBrackets } from "./links.ts"

const picked = (target: string, path: string, heading?: string) => ({
  target,
  path,
  name: target,
  ...(heading ? { heading } : {}),
})

describe("the link to what was picked", () => {
  it("is a wikilink, or the address", () => {
    expect(linkTo(picked("Ideas", "Ideas.md"))).toBe("[[Ideas]]")
    expect(linkTo(picked("Work/Ideas", "../Work/Ideas.md", "Next"))).toBe(
      "[[Work/Ideas#Next]]",
    )
    expect(linkTo({ address: "https://example.com/a?b=c" })).toBe(
      "https://example.com/a?b=c",
    )
  })

  it("is a path when a wikilink cannot have the name", () => {
    expect(linkTo(picked("Ideas [old]", "Ideas [old].md"))).toBe(
      "./Ideas%20%5Bold%5D.md",
    )
    expect(linkTo(picked("Ideas", "../Work/Ideas.md", "a|b 100%"))).toBe(
      "../Work/Ideas.md#a%7Cb%20100%25",
    )
    // As a wikilink it would be read as an address.
    expect(linkTo(picked("Plan: next", "Plan: next.md"))).toBe(
      "./Plan%3A%20next.md",
    )
  })

  it("is none for a name with what starts a heading", () => {
    expect(linkTo(picked("C# notes", "C# notes.md"))).toBeUndefined()
  })
})

it("finds the [[ that was just typed", () => {
  expect(typedBrackets("[", "[[")).toBe(0)
  expect(typedBrackets("see [ now", "see [[ now")).toBe(4)
  expect(typedBrackets("[[a]] and [", "[[a]] and [[")).toBe(10)
  expect(typedBrackets("see ", "see [[")).toBe(4)
  expect(typedBrackets("[[", "[[a")).toBeUndefined()
  // One more after a `[[` that was left as text.
  expect(typedBrackets("[[", "[[[")).toBeUndefined()
  expect(typedBrackets("[[a", "[[")).toBeUndefined()
  expect(typedBrackets("", "[[Ideas]]")).toBeUndefined()
})
