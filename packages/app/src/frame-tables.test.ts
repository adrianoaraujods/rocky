import { afterEach, expect, it, vi } from "vitest"

import { frameTables } from "./frame-tables.ts"

afterEach(() => document.body.replaceChildren())

it("lists a workbook's sheets with the page that reads its tables, and once", async () => {
  const tables = frameTables(async () => ({ "index.html": "<p>reads</p>" }))
  const file = { path: "Costs.xlsx", bytes: new Uint8Array([1, 2]) }
  const table = tables.read({ ...file, place: "" })
  const sheets = tables.sheets(file)
  const frame = await vi.waitFor(() => {
    const [found, ...others] = document.querySelectorAll("iframe")
    expect(others).toEqual([])
    if (!found?.contentWindow) throw new Error("There is no page")
    return found.contentWindow
  })
  const asked = vi.spyOn(frame, "postMessage")
  const says = (data: object) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame,
        data: { rocky: 1, ...data },
      }),
    )
  const answer = (at: number, data: object) =>
    says({ ...(asked.mock.calls[at]?.[0] as object), ...data })
  says({ event: "table.exports" })
  expect(asked.mock.calls[0]?.[0]).toMatchObject({ place: "" })
  answer(0, { event: "table.exported", nothing: "empty", of: "file" })
  expect(await table).toEqual({ nothing: "empty", of: "file" })
  expect(asked.mock.calls[1]?.[0]).toMatchObject({ list: "sheets" })
  const names = [
    { name: "Zebra", place: "Zebra" },
    { name: "A1", place: "'A1'" },
  ]
  answer(1, { event: "table.exported", sheets: names })
  expect(await sheets).toEqual(names)

  const again = { path: "Costs.xlsx", bytes: new Uint8Array([1, 2]) }
  expect(await tables.sheets(again)).toEqual(names)
  expect(asked).toHaveBeenCalledTimes(2)
})

it("keeps other answers while it reads a large workbook", async () => {
  const tables = frameTables(async () => ({ "index.html": "<p>reads</p>" }))
  const small = { path: "Small.xlsx", bytes: new Uint8Array(1), place: "" }
  const first = tables.read(small)
  const large = { path: "Large.xlsx", bytes: new Uint8Array(9 << 20) }
  void tables.read({ ...large, place: "" }).catch(() => {})
  void tables.read(small)
  const frame = await vi.waitFor(() => {
    const found = document.querySelector("iframe")?.contentWindow
    if (!found) throw new Error("There is no page")
    return found
  })
  const asked = vi.spyOn(frame, "postMessage")
  const says = (data: object) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame,
        data: { rocky: 1, ...data },
      }),
    )
  says({ event: "table.exports" })
  for (let at = 0; at < asked.mock.calls.length && at < 5; at++)
    says({
      ...(asked.mock.calls[at]?.[0] as object),
      event: "table.exported",
      nothing: "empty",
      of: "file",
    })
  await first
  // One for each file.
  expect(asked).toHaveBeenCalledTimes(2)
})
