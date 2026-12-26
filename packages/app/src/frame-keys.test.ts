import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createFrameKeys } from "./frame-keys.ts"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** Presses a key in the app, as the user does; gives whether it was let through. */
function type(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, ...init })
  const trusted = new Proxy(event, {
    get: (target, name) => {
      if (name === "isTrusted") return true
      const value = Reflect.get(target, name)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  for (const listener of listeners) listener(trusted)
  return !event.defaultPrevented
}

const listeners = new Set<(event: KeyboardEvent) => void>()
beforeEach(() => {
  listeners.clear()
  vi.spyOn(window, "addEventListener").mockImplementation(((
    _type: string,
    listener: (event: KeyboardEvent) => void,
  ) => listeners.add(listener)) as typeof window.addEventListener)
  vi.spyOn(window, "removeEventListener").mockImplementation(((
    _type: string,
    listener: (event: KeyboardEvent) => void,
  ) => listeners.delete(listener)) as typeof window.removeEventListener)
})
afterEach(() => void vi.restoreAllMocks())

it("gives the picker the page's keys first, then its own", () => {
  const keys = createFrameKeys()
  const pressed: string[] = []
  keys.asked()
  keys.heard("a")
  keys.ready((key) => pressed.push(key))
  expect(pressed).toEqual(["a"])
  expect(type("c")).toBe(false)
  expect(type("r", { ctrlKey: true })).toBe(true)
  keys.heard("b")
  keys.sent()
  expect(pressed).toEqual(["a", "b", "c"])
  expect(type("d")).toBe(true)
})

it("does not wait for a page that sent all its keys, or that hangs", () => {
  const keys = createFrameKeys()
  const pressed: string[] = []
  const press = (key: string) => void pressed.push(key)
  keys.asked()
  keys.sent()
  keys.ready(press)
  expect(type("a")).toBe(true)
  keys.over()

  keys.asked()
  keys.ready(press)
  expect(type("Escape")).toBe(false)
  vi.runAllTimers()
  expect(pressed).toEqual(["Escape"])
  expect(type("b")).toBe(true)
})

it("drops what was typed long before the picker opened", () => {
  const keys = createFrameKeys()
  const press = vi.fn<(key: string) => void>()
  keys.asked()
  keys.heard("a")
  keys.heard("Enter")
  keys.sent()
  vi.advanceTimersByTime(1500)
  keys.ready(press)
  expect(press).not.toHaveBeenCalled()
})

it("leaves out a held Enter, and keeps what AltGr types in order", () => {
  const keys = createFrameKeys()
  const pressed: string[] = []
  keys.asked()
  keys.ready((key) => pressed.push(key))
  type("Enter", { repeat: true })
  type("a")
  type("@", { ctrlKey: true, altKey: true, modifierAltGraph: true })
  expect(type("Dead")).toBe(true)
  keys.sent()
  expect(pressed).toEqual(["a", "@"])
})

it("forgets the keys once the picker is gone", () => {
  const keys = createFrameKeys()
  const press = vi.fn<(key: string) => void>()
  keys.asked()
  keys.ready(press)
  type("a")
  keys.over()
  vi.runAllTimers()
  keys.heard("b")
  expect(press).not.toHaveBeenCalled()
  expect(type("c")).toBe(true)
})
