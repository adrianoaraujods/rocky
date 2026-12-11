import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(() => {
  cleanup()
  document.documentElement.className = ""
})

describe("App shell", () => {
  it("starts in the theme it is given", () => {
    render(<App initialTheme="dark" />)

    expect(document.documentElement.classList.contains("dark")).toBe(true)
    expect(screen.getByRole("main")).toBeTruthy()
  })

  it("opens the command palette with Ctrl+P and runs a command", async () => {
    const user = userEvent.setup()
    render(<App initialTheme="light" />)

    await user.keyboard("{Control>}p{/Control}")
    const palette = await screen.findByRole("dialog", {
      name: "Command palette",
    })
    await user.type(palette.querySelector("input") as HTMLInputElement, "dark")
    await user.keyboard("{Enter}")

    expect(document.documentElement.classList.contains("dark")).toBe(true)
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull()
  })

  it("switches between light and dark from the toggle", async () => {
    const user = userEvent.setup()
    render(<App initialTheme="light" />)
    expect(document.documentElement.classList.contains("dark")).toBe(false)

    await user.click(
      screen.getByRole("button", { name: "Switch to dark theme" }),
    )
    expect(document.documentElement.classList.contains("dark")).toBe(true)

    await user.click(
      screen.getByRole("button", { name: "Switch to light theme" }),
    )
    expect(document.documentElement.classList.contains("dark")).toBe(false)
  })
})
