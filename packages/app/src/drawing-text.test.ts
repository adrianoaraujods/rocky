import { expect, it } from "vitest"

import { drawnText, sameDrawing, withPropertiesOf } from "./drawing-text.ts"

const DRAWN = `{
  "type": "excalidraw",
  "elements": []
}`

it("gives what a page saves the properties of its file, as written there", () => {
  const file = `{"type":"excalidraw","elements":[{"text":"} \\"properties\\": \\\\"}],
  "properties": {"title":"A \\"plan\\"",  "tags":["a"]}, "files":{}}`
  expect(withPropertiesOf(file, DRAWN)).toBe(`{
  "properties": {"title":"A \\"plan\\"",  "tags":["a"]},
  "type": "excalidraw",
  "elements": []
}`)
})

it("adds no entry for a file without properties", () => {
  const nested = `{"type":"excalidraw","elements":[{"properties":{"a":1}}]}`
  for (const file of ["", "not JSON", DRAWN, nested])
    expect(withPropertiesOf(file, DRAWN)).toBe(DRAWN)
})

it("tells a change to the drawing from one to its properties", () => {
  const plain = `{"type":"excalidraw","elements":[]}`
  const titled = `{"properties":{"title":"Plan"},"type":"excalidraw","elements":[]}`
  expect(sameDrawing(plain, titled)).toBe(true)
  expect(sameDrawing(titled, titled.replace("[]", "[1]"))).toBe(false)
  expect(sameDrawing("broken", "broken too")).toBe(false)
})

it("is the same text for a drawing whatever its properties are, and hides no damage", () => {
  const titled = `{"properties":{"title":"Plan"},"type":"excalidraw","elements":[]}`
  expect(drawnText(titled)).toBe(drawnText(titled.replace("Plan", "Map")))
  expect(JSON.parse(drawnText(titled))).toMatchObject({ elements: [] })
  expect(() => JSON.parse(drawnText(`${titled}}`))).toThrow(SyntaxError)
  expect(drawnText("broken")).toBe("broken")
})
