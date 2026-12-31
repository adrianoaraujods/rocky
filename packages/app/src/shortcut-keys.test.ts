import { afterEach, describe, expect, it, vi } from "vitest"

import { isShortcut, pressedShortcut, shortcutLabel } from "./shortcut-keys.ts"
import { pressShortcut } from "./use-shortcuts.ts"

const press = (key: string, options: KeyboardEventInit = {}) =>
  pressedShortcut(new KeyboardEvent("keydown", { key, ...options }))

describe("the shortcut a key press is", () => {
  it("has the modifiers in one order, with Cmd as Ctrl", () => {
    expect(press("g", { ctrlKey: true })).toBe("Mod+G")
    expect(press("g", { metaKey: true })).toBe("Mod+G")
    expect(press("G", { ctrlKey: true, shiftKey: true, altKey: true })).toBe(
      "Mod+Shift+Alt+G",
    )
    expect(press("j", { altKey: true })).toBe("Alt+J")
    expect(press("F2")).toBe("F2")
    expect(press("Delete")).toBe("Delete")
  })

  it("is the key's place when it types something else", () => {
    const held = { ctrlKey: true, shiftKey: true }
    expect(press("!", { ...held, code: "Digit1" })).toBe("Mod+Shift+1")
    expect(press("щ", { ctrlKey: true, code: "KeyO" })).toBe("Mod+O")
    expect(press("ß", { altKey: true, code: "KeyS" })).toBe("Alt+S")
    expect(press("Dead", { altKey: true, code: "KeyE" })).toBe("Alt+E")
  })

  it("has = for a plus, wherever that is", () => {
    const ctrl = { ctrlKey: true }
    expect(press("=", { ...ctrl, code: "Equal" })).toBe("Mod+=")
    expect(press("+", { ...ctrl, code: "NumpadAdd" })).toBe("Mod+=")
    // As on a German keyboard.
    expect(press("+", { ...ctrl, code: "BracketRight" })).toBe("Mod+=")
    expect(press("+", { ...ctrl, shiftKey: true, code: "Equal" })).toBe(
      "Mod+Shift+=",
    )
    expect(press("-", { ...ctrl, code: "NumpadSubtract" })).toBe("Mod+-")
    expect(press("0", { ...ctrl, code: "Numpad0" })).toBe("Mod+0")
  })

  it("is none for text, a character of AltGr and other keys", () => {
    expect(press("g")).toBeUndefined()
    expect(press("G", { shiftKey: true })).toBeUndefined()
    expect(
      press("@", {
        ctrlKey: true,
        altKey: true,
        code: "KeyQ",
        modifierAltGraph: true,
      }),
    ).toBeUndefined()
    expect(press("Enter", { ctrlKey: true })).toBeUndefined()
    expect(press("Control", { ctrlKey: true })).toBeUndefined()
  })

  it("can be Delete only in the file tree", () => {
    expect(isShortcut("Delete", "tree")).toBe(true)
    expect(isShortcut("Delete")).toBe(false)
    expect(isShortcut("Mod+Delete", "editor")).toBe(false)
  })
})

describe("on macOS", () => {
  afterEach(() => vi.restoreAllMocks())

  it("a shortcut is pressed with Cmd, and Ctrl is left to the system", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel")
    expect(press("h", { metaKey: true })).toBe("Mod+H")
    expect(press("h", { ctrlKey: true })).toBeUndefined()
    expect(press("f", { ctrlKey: true, metaKey: true })).toBeUndefined()
    expect(press("j", { altKey: true })).toBe("Alt+J")
    expect(shortcutLabel("Mod+Shift+g")).toBe("Cmd+Shift+G")
  })

  it("a key that a plugin's page hands over is heard as Cmd", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel")
    const heard: (string | undefined)[] = []
    const target = document.createElement("div")
    target.addEventListener("keydown", (event) =>
      heard.push(pressedShortcut(event)),
    )
    pressShortcut(target, "Mod+W", false)
    expect(heard).toEqual(["Mod+W"])
  })
})
