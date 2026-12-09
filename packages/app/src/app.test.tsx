import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "./index.ts";

afterEach(() => {
  cleanup();
  document.documentElement.className = "";
});

describe("App shell", () => {
  it("starts in the theme it is given", () => {
    render(<App initialTheme="dark" />);

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(screen.getByRole("main")).toBeTruthy();
  });

  it("switches between light and dark from the toggle", async () => {
    const user = userEvent.setup();
    render(<App initialTheme="light" />);
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    await user.click(
      screen.getByRole("button", { name: "Switch to dark theme" }),
    );
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await user.click(
      screen.getByRole("button", { name: "Switch to light theme" }),
    );
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
