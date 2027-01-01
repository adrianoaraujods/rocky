import type { Property } from "@rocky/client"
import { expect, it } from "vitest"

import { withMoves } from "./property-moves.ts"
import { UnwrittenProperties } from "./unwritten-properties.ts"

const abc = () => "abc"
const abz = () => "abz"
const all = (keys: string): Property[] =>
  [...keys].map((key) => ({ key, value: key }))
const keys = (properties: readonly Property[]) =>
  properties.map(({ key }) => key).join("")

it("moves properties one after another, and leaves out what is gone", () => {
  expect(
    keys(
      withMoves(all("abcd"), [
        { key: "d", before: "a" },
        { key: "a", before: undefined },
        { key: "x", before: "a" },
        { key: "b", before: "x" },
      ]),
    ),
  ).toBe("dbca")
})

/** The properties of a header that is just their keys. */
const readKeys = (text: string) => ({
  properties: all(text.toLowerCase()).map((property, at) => ({
    ...property,
    value: text[at] ?? "",
  })),
  title: null,
  header: { from: 0, to: text.length },
  error: null,
})
/** A header that is just its keys, and refuses to have `z` moved off its end. */
function client() {
  return {
    readProperties: async (text: string) => readKeys(text),
    writeProperties: async (_text: string, properties: Property[]) => {
      const written = properties.map(({ value }) => String(value)).join("")
      if (/z./i.test(written)) throw new Error("z is anchored")
      return written
    },
  }
}

it("writes a move and an edit made at once", async () => {
  const unwritten = new UnwrittenProperties()
  const moved = unwritten.move(client(), abc, { key: "c", before: "a" })
  const edited = unwritten.write(client(), abc, "b", "B")
  expect(await moved).toBeUndefined()
  expect(await edited).toEqual({ before: "abc", after: "caB" })
})

it("gives up a move that is refused, but not the edit made with it", async () => {
  const unwritten = new UnwrittenProperties()
  void unwritten.move(client(), abz, { key: "z", before: "a" })
  const written = await unwritten.write(client(), abz, "b", "B")
  expect(written).toMatchObject({ before: "abz", after: "aBz" })
  expect(written?.refused).toEqual(new Error("z is anchored"))
  // Nothing is left to try again.
  expect(await unwritten.write(client(), () => "aBz", "a", "A")).toEqual({
    before: "aBz",
    after: "ABz",
  })
})

it("keeps a move made just before one that is refused", async () => {
  const unwritten = new UnwrittenProperties()
  void unwritten.move(client(), abz, { key: "b", before: "a" })
  const written = await unwritten.move(client(), abz, { key: "z", before: "a" })
  expect(written).toMatchObject({ before: "abz", after: "baz" })
  expect(written?.refused).toEqual(new Error("z is anchored"))
})
