import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { SignIn } from "./sign-in.tsx"

afterEach(cleanup)

describe("SignIn", () => {
  it("is ready for another try after a wrong password", async () => {
    const user = userEvent.setup()
    const tried: string[] = []
    render(
      <SignIn
        onSignIn={async (password) => {
          tried.push(password)
          throw new Error("Wrong password")
        }}
      />,
    )
    await user.type(screen.getByLabelText("Password"), "first{Enter}")
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Wrong password",
    )
    // Typing replaces the wrong password, with no click.
    await user.keyboard("second{Enter}")
    expect(tried).toEqual(["first", "second"])
  })

  it("says it is signing in while it waits", async () => {
    const user = userEvent.setup()
    render(<SignIn onSignIn={() => new Promise(() => {})} />)
    await user.type(screen.getByLabelText("Password"), "x{Enter}")
    const button = screen.getByRole("button", { name: "Signing in…" })
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })
})
