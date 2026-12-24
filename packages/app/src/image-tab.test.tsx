import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { ImageTab } from "./image-tab.tsx"

afterEach(cleanup)

it("shows the indexed image bytes in an image tab and releases their URL", async () => {
  URL.createObjectURL = vi
    .fn<typeof URL.createObjectURL>()
    .mockReturnValue("blob:rocky-image")
  URL.revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>()
  const readFile = vi
    .fn<(path: string) => Promise<Uint8Array>>()
    .mockResolvedValue(new Uint8Array([1, 2, 3]))
  const file = { path: "Assets/photo.png", name: "photo.png" }
  const view = render(<ImageTab file={file} readFile={readFile} />)

  const image = await screen.findByRole("img", { name: "photo.png" })

  expect(readFile).toHaveBeenCalledWith("Assets/photo.png")
  expect(image.getAttribute("src")).toBe("blob:rocky-image")
  expect(URL.createObjectURL).toHaveBeenCalledWith(
    expect.objectContaining({ type: "image/png" }),
  )
  view.unmount()
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:rocky-image")
})

it("says so when the file is not a picture the browser can show, and tries again", async () => {
  URL.createObjectURL = vi
    .fn<typeof URL.createObjectURL>()
    .mockReturnValue("blob:rocky-image")
  URL.revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>()
  const readFile = vi
    .fn<(path: string) => Promise<Uint8Array>>()
    .mockResolvedValue(new Uint8Array([1]))
  render(
    <ImageTab
      file={{ path: "bad.png", name: "bad.png" }}
      readFile={readFile}
    />,
  )

  fireEvent.error(await screen.findByRole("img", { name: "bad.png" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "bad.png could not be shown",
  )
  expect(screen.queryByRole("img", { name: "bad.png" })).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Try again" }))
  expect(await screen.findByRole("img", { name: "bad.png" })).toBeTruthy()
  expect(screen.queryByRole("alert")).toBeNull()
  expect(readFile).toHaveBeenCalledTimes(2)
})

it("shows the picture again when its file changed, the old one until then", async () => {
  let made = 0
  URL.createObjectURL = vi
    .fn<typeof URL.createObjectURL>()
    .mockImplementation(() => `blob:${++made}`)
  URL.revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>()
  const answers: ((bytes: Uint8Array) => void)[] = []
  const readFile = () =>
    new Promise<Uint8Array>((resolve) => {
      answers.push(resolve)
    })
  const file = { path: "photo.png", name: "photo.png" }
  const shown = () => screen.getByRole("img").getAttribute("src")
  const view = render(<ImageTab file={file} readFile={readFile} />)
  await act(async () => answers[0]?.(new Uint8Array([1])))
  expect(shown()).toBe("blob:1")

  view.rerender(<ImageTab file={file} readFile={readFile} revision={1} />)
  expect(shown()).toBe("blob:1")
  expect(URL.revokeObjectURL).not.toHaveBeenCalled()

  await act(async () => answers[1]?.(new Uint8Array([2])))
  expect(shown()).toBe("blob:2")
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1")
})
