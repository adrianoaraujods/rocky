import { describe, expect, it } from "vitest"

import { iconNames, findIcon } from "./lucide-set.ts"
import { readNoteIcon } from "./note-icon.ts"

/** What `value` shows: an icon by its name in the set, or a text. */
function shown(value: string): string | undefined {
  const icon = readNoteIcon(value)
  const found = icon?.name === undefined ? undefined : findIcon(icon.name)
  return found ? `<${found.name}>` : icon?.text
}

describe("a note's icon", () => {
  it.each([
    ["a", "a"],
    [" Hi ", "Hi"],
    ["tv", "tv"],
    ["x", "x"],
    ["42", "42"],
    ["çã", "çã"],
    // Letters with their accents apart.
    ["e\u0301o\u0302", "e\u0301o\u0302"],
    ["日本", "日本"],
    ["नि", "नि"],
    ["📚", "📚"],
    ["🇧🇷", "🇧🇷"],
    ["👨‍👩‍👧‍👦", "👨‍👩‍👧‍👦"],
    ["👍🏽", "👍🏽"],
    ["❤️", "❤️"],
  ])("shows one or two characters as they are: %s", (value, text) => {
    expect(shown(value)).toBe(text)
  })

  it.each([
    ["book-open", "book-open"],
    ["BookOpen", "book-open"],
    ["BOOK-OPEN", "book-open"],
    ["bookopen", "book-open"],
    ["map", "map"],
    ["grid-3x3", "grid-3x3"],
    ["Grid3x3", "grid-3x3"],
    ["letters", "letters"],
    ["LetterS", "letter-s"],
    // An older name of `house`.
    ["home", "house"],
    ["lucide:x", "x"],
    ["Lucide:Tv", "tv"],
    ["lucide:book-open", "book-open"],
  ])("shows the icon with that name: %s", (value, name) => {
    expect(shown(value)).toBe(`<${name}>`)
  })

  it.each([
    ["Hello World", "HW"],
    ["Hello  big World", "Hb"],
    ["book open", "bo"],
    ["Ícaro Único", "ÍÚ"],
    ["Привет мир", "Пм"],
    ["👨‍👩‍👧 family", "👨‍👩‍👧f"],
  ])("shows the first letters of two words: %s", (value, text) => {
    expect(shown(value)).toBe(text)
  })

  it.each([
    ["Hello", "H"],
    ["Ação", "A"],
    ["e\u0301tude", "e\u0301"],
    ["こんにちは", "こ"],
    ["🇧🇷🇵🇹🇦🇴", "🇧🇷"],
    ["constructor", "c"],
    ["createLucideIcon", "c"],
  ])("shows the first character of anything else: %s", (value, text) => {
    expect(shown(value)).toBe(text)
  })

  it.each(["", "  ", "lucide:", "lucide:nothing-like-it"])(
    "shows nothing of its own for %j",
    (value) => {
      expect(shown(value)).toBeUndefined()
    },
  )
})

it("finds each icon by the name it is listed by", () => {
  expect(iconNames.length).toBeGreaterThan(1500)
  expect(iconNames.filter((name) => findIcon(name)?.name !== name)).toEqual([])
})
