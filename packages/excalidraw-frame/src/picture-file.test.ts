import { describe, expect, it } from "vitest"

import {
  connectedFiles,
  pictureFileOf,
  refitted,
  withPictureFile,
} from "./picture-file.ts"

const from = (file: unknown, extra = {}) => ({
  type: "image",
  customData: { rocky: { file } },
  ...extra,
})

describe("the file a picture came from", () => {
  it("is kept beside what else is there", () => {
    const customData = { mine: 1, rocky: { other: 2 } }
    const kept = withPictureFile(customData, "/Images/Rome.png")
    expect(kept).toEqual({
      mine: 1,
      rocky: { other: 2, file: "/Images/Rome.png" },
    })
    expect(pictureFileOf({ type: "image", customData: kept })).toBe(
      "/Images/Rome.png",
    )
  })

  it("is only read from a picture, as a path from the vault's root", () => {
    expect(pictureFileOf(from("/a.png", { type: "text" }))).toBeUndefined()
    for (const file of [3, null, "a.png", "../a.png", "https://a.b/c.png"])
      expect(pictureFileOf(from(file))).toBeUndefined()
    expect(pictureFileOf({ type: "image", customData: "x" })).toBeUndefined()
  })

  it("is listed once for a whole drawing, but for what is deleted", () => {
    const text = JSON.stringify({
      type: "excalidraw",
      elements: [
        from("/a.png"),
        from("/a.png"),
        from("/b.svg"),
        from("/gone.png", { isDeleted: true }),
        null,
      ],
    })
    expect(connectedFiles(text)).toEqual(["/a.png", "/b.svg"])
    expect(connectedFiles("")).toEqual([])
    expect(connectedFiles("{ damaged rocky")).toEqual([])
    expect(connectedFiles('{"elements":{"rocky":1}}')).toEqual([])
  })
})

describe("a new picture in place of the old", () => {
  const box = { x: 10, y: 20, width: 200, height: 100, crop: null }

  it("has the same place and size when the proportions are the same", () => {
    const now = { width: 800, height: 400 }
    expect(refitted(box, { width: 400, height: 200 }, now)).toEqual(box)
    // One side rounded, as a smaller copy of a picture has it.
    expect(
      refitted(box, { width: 401, height: 200 }, { width: 200, height: 100 }),
    ).toEqual(box)
    // One that the user stretched stays so.
    const wide = { ...box, width: 900 }
    expect(refitted(wide, { width: 400, height: 200 }, now)).toEqual(wide)
  })

  it("shows the same part when the proportions are the same", () => {
    const crop = {
      x: 100,
      y: 50,
      width: 200,
      height: 100,
      naturalWidth: 400,
      naturalHeight: 200,
    }
    expect(
      refitted({ ...box, crop }, undefined, { width: 800, height: 400 }),
    ).toEqual({
      ...box,
      crop: {
        x: 200,
        y: 100,
        width: 400,
        height: 200,
        naturalWidth: 800,
        naturalHeight: 400,
      },
    })
  })

  it("is whole, as large and around the same middle, with others", () => {
    const old = { width: 400, height: 200 }
    const crop = { x: 0, y: 0, ...old, naturalWidth: 500, naturalHeight: 250 }
    const tall = { width: 300, height: 600 }
    for (const one of [box, { ...box, crop }])
      expect(refitted(one, old, tall)).toEqual({
        x: 60,
        y: -30,
        width: 100,
        height: 200,
        crop: null,
      })
    expect(refitted(refitted(box, old, tall), tall, old)).toEqual(box)
  })

  it("is whole when the file's crop makes no sense", () => {
    const crop = { x: 0, y: 0, width: 1, height: 1 }
    const damaged = { ...box, crop: crop as never }
    expect(refitted(damaged, undefined, { width: 400, height: 200 })).toEqual(
      box,
    )
  })
})
