import { expect, it, vi } from "vitest"

import { PdfPlaces, type ShownPdf } from "./pdf-places.ts"

const PATH = "Paper.pdf"
const pdf = () => ({}) as ShownPdf

it("has the PDF of the tab in use, of two with one file", async () => {
  const places = new PdfPlaces()
  const [one, two] = [pdf(), pdf()]
  const goTo = { one: vi.fn<() => void>(), two: vi.fn<() => void>() }
  const changed = vi.fn<() => void>()
  places.onShownChange(changed)
  for (const [tabId, shown] of [
    ["one", one],
    ["two", two],
  ] as const) {
    places.show(PATH, shown, tabId)
    places.register(PATH, goTo[tabId], tabId)
  }

  changed.mockClear()
  places.inUse("one")
  expect(changed).toHaveBeenCalledOnce()
  expect(places.shownAt(PATH)).toBe(one)
  await places.openAt(PATH, 3, async () => true)
  expect(goTo.one).toHaveBeenCalledWith(3)
  expect(goTo.two).not.toHaveBeenCalled()

  places.inUse("two")
  expect(places.shownAt(PATH)).toBe(two)
})

it("still has the PDF of one tab once the other is gone", async () => {
  const places = new PdfPlaces()
  const [one, two] = [pdf(), pdf()]
  const goToOne = vi.fn<() => void>()
  places.show(PATH, one, "one")
  places.register(PATH, goToOne, "one")
  const gone = [
    places.show(PATH, two, "two"),
    places.register(PATH, () => {}, "two"),
  ]
  places.inUse("two")
  for (const end of gone) end()

  expect(places.shownAt(PATH)).toBe(one)
  await places.openAt(PATH, 2, async () => true)
  expect(goToOne).toHaveBeenCalledWith(2)
})
