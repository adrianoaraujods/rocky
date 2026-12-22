import { act, cleanup, render, waitFor } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, expect, it, vi } from "vitest"

import { useBackCloses } from "./back-closes.ts"

function Overlay({ open, onBack }: { open: boolean; onBack: () => void }) {
  useBackCloses(open, onBack)
  return null
}

const held = () => window.history.state?.rockyOverlay === true

afterEach(async () => {
  cleanup()
  await waitFor(() => expect(held()).toBe(false))
})

it("calls back once, and leaves no entry behind", async () => {
  const onBack = vi.fn<() => void>()
  render(
    <StrictMode>
      <Overlay open onBack={onBack} />
    </StrictMode>,
  )
  const length = window.history.length
  expect(held()).toBe(true)
  act(() => window.history.back())
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
  expect(held()).toBe(false)
  expect(window.history.length).toBe(length)
})

it("drops its entry when closed another way, without calling back", async () => {
  const onBack = vi.fn<() => void>()
  const view = render(<Overlay open onBack={onBack} />)
  view.rerender(<Overlay open={false} onBack={onBack} />)
  await waitFor(() => expect(held()).toBe(false))
  expect(onBack).not.toHaveBeenCalled()
})

it("still works for what opens right after a close", async () => {
  const onBack = vi.fn<() => void>()
  const view = render(<Overlay open onBack={onBack} />)
  view.rerender(<Overlay open={false} onBack={onBack} />)
  // The step back has been asked for and has not happened yet.
  await new Promise((resolve) => setTimeout(resolve, 0))
  view.rerender(<Overlay open onBack={onBack} />)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(held()).toBe(true)
  expect(onBack).not.toHaveBeenCalled()
  act(() => window.history.back())
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
})
