import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { framePictures } from "./frame-pictures.ts"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

const PAGE = async () => ({ "index.html": "<p>draws</p>" })

const drawTexts = () => {
  const draw = framePictures(PAGE)
  return (text: string, wanted?: () => boolean) => draw({ text }, wanted)
}

/** The hidden page, and what it is asked for. */
async function opened() {
  await vi.advanceTimersByTimeAsync(0)
  const frame = document.querySelector("iframe")
  const page = frame?.contentWindow
  if (!page) throw new Error("There is no page")
  const asked = vi.spyOn(page, "postMessage")
  const says = (data: object) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: page,
        data: { rocky: 1, ...data },
      }),
    )
  return { frame, asked, says }
}

it("draws one at a time, and one that hangs fails alone", async () => {
  const picture = drawTexts()
  const slow = picture("slow").catch((cause: Error) => cause.message)
  const good = picture("good")
  const first = await opened()
  first.says({ event: "picture.exports" })
  expect(first.asked).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await slow).toBe("The page that draws it did not answer.")

  const second = await opened()
  expect(second.frame).not.toBe(first.frame)
  second.says({ event: "picture.exports" })
  const [request] = second.asked.mock.calls[0] ?? []
  expect(request).toMatchObject({ text: "good" })
  second.says({
    ...(request as object),
    event: "picture.exported",
    light: "l",
    dark: "d",
  })
  expect(await good).toEqual({ light: "l", dark: "d" })
  // Asked again, it is there; and the page goes once nothing asks.
  expect(await picture("good")).toEqual({ light: "l", dark: "d" })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(document.querySelector("iframe")).toBeNull()
})

it("skips what nobody wants any more, and draws what is asked for again", async () => {
  const picture = drawTexts()
  let here = true
  const passed = picture("passed", () => here).catch(
    (cause: Error) => cause.message,
  )
  const back = picture("back", () => here)
  const again = picture("back")
  here = false
  const page = await opened()
  page.says({ event: "picture.exports" })
  expect(await passed).toBe("The picture is no longer wanted.")
  const [request] = page.asked.mock.calls[0] ?? []
  expect(request).toMatchObject({ text: "back" })
  page.says({ ...(request as object), event: "picture.exported", empty: true })
  expect(await back).toBe("empty")
  expect(await again).toBe("empty")

  here = true
  const once = picture("passed", () => here)
  await vi.advanceTimersByTimeAsync(0)
  const [second] = page.asked.mock.calls[1] ?? []
  expect(second).toMatchObject({ text: "passed" })
  page.says({
    ...(second as object),
    event: "picture.exported",
    light: "l",
    dark: "d",
  })
  expect(await once).toEqual({ light: "l", dark: "d" })
})

it("draws a text asked for again after many others, while someone wants it", async () => {
  const picture = drawTexts()
  let wanted = true
  const old = picture("old", () => wanted).catch(() => "failed")
  for (let i = 0; i < 50; i++) void picture(`other ${i}`).catch(() => {})
  let seen = true
  const first = picture("old", () => seen).catch(() => "failed")
  const back = picture("old")
  wanted = false
  seen = false
  const page = await opened()
  page.says({ event: "picture.exports" })
  for (let i = 0; i < 52; i++) {
    const request = page.asked.mock.calls[i]?.[0] as object | undefined
    if (request)
      page.says({ ...request, event: "picture.exported", empty: true })
  }
  expect(await back).toBe("empty")
  expect(await first).toBe("empty")
  expect(await old).toBe("failed")
})

it("draws a drawing again when a picture of the vault in it is another", async () => {
  const draw = framePictures(PAGE)
  const text = "plan"
  const pictures = [{ file: "/a.png", dataURL: "data:image/png;base64,AA" }]
  const before = draw({ text, pictures })
  const page = await opened()
  page.says({ event: "picture.exports" })
  const asked = () => page.asked.mock.lastCall?.[0] as Record<string, unknown>
  expect(asked()).toMatchObject({ event: "picture.export", text, pictures })
  const answer = (light: string) =>
    page.says({
      event: "picture.exported",
      requestId: asked().requestId,
      light,
      dark: "",
    })
  answer("old")
  expect(await before).toEqual({ light: "old", dark: "" })
  expect(await draw({ text, pictures: [...pictures] })).toEqual({
    light: "old",
    dark: "",
  })
  const after = draw({ text, pictures: [{ ...pictures[0]!, dataURL: "new" }] })
  answer("new")
  expect(await after).toEqual({ light: "new", dark: "" })
})

it("asks again for old pictures once those kept take too much", async () => {
  const picture = drawTexts()
  const page = { ...(await (void picture("0"), opened())) }
  page.says({ event: "picture.exports" })
  const asked = () => page.asked.mock.calls.length
  const answer = async (drawn: Promise<unknown>) => {
    const request = page.asked.mock.lastCall?.[0] as object
    const light = "x".repeat(20 * 1024 * 1024)
    page.says({ ...request, event: "picture.exported", light, dark: "" })
    await drawn
  }
  await answer(picture("0"))
  for (const text of ["1", "2", "3"]) await answer(picture(text))
  expect(asked()).toBe(4)
  void picture("3")
  expect(asked()).toBe(4)
  void picture("0")
  expect(asked()).toBe(5)
})
