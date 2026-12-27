import { describe, expect, it } from "vitest"

import { readIsoDate, readTime } from "./iso-date.ts"

describe("a date in ISO format", () => {
  it.each([
    ["2026-12-24", { day: "2026-12-24" }],
    ["2024-02-29", { day: "2024-02-29" }],
    ["0026-01-02", { day: "0026-01-02" }],
    ["2026-12-24T14:30", { day: "2026-12-24", time: "14:30" }],
    ["2026-12-24T14:30:15", { day: "2026-12-24", time: "14:30:15" }],
  ])("reads %s", (text, date) => {
    expect(readIsoDate(text)).toEqual(date)
  })

  it.each([
    "",
    "2026",
    "2026-12",
    "2026-02-30",
    "2025-02-29",
    "2026-13-01",
    "2026-00-10",
    "2026-1-2",
    "24/12/2026",
    "2026-12-24 14:30",
    "2026-12-24T24:00",
    "2026-12-24T14:60",
    "2026-12-24T14",
    "2026-12-24T14:30Z",
    "2026-12-24T14:30-03:00",
    "2026-12-24T14:30:15.250",
    "2026-12-24, at home",
    "2026-12-24\n",
  ])("leaves %j as text", (text) => {
    expect(readIsoDate(text)).toBeUndefined()
  })
})

it.each([
  ["14:30", "14:30"],
  ["9:05", "09:05"],
  ["1430", "14:30"],
  ["14:30:15", "14:30:15"],
  ["143", undefined],
  ["24:00", undefined],
  ["2 pm", undefined],
])("reads the time typed as %s", (typed, time) => {
  expect(readTime(typed)).toBe(time)
})
