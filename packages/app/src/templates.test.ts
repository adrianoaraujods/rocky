import { expect, it } from "vitest"

import { localTime } from "./templates.ts"

it("gives the core the time where the user is", () => {
  expect(localTime(new Date(2026, 2, 7, 14, 5, 9))).toBe("2026-03-07T14:05:09")
})
