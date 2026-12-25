import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

const css = readFileSync(
  resolve(import.meta.dirname, "../../ui/src/styles/globals.css"),
  "utf8",
)

/** The theme's opaque colours, by name, as linear RGB. */
function theme(selector: string): Record<string, number[]> {
  const block = css.slice(css.indexOf(`\n${selector} {`)).split("\n}")[0]
  const colors: Record<string, number[]> = {}
  for (const [, name, l, c, h] of block.matchAll(
    /--([\w-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/g,
  )) {
    const hue = (Number(h) * Math.PI) / 180
    const a = Number(c) * Math.cos(hue)
    const b = Number(c) * Math.sin(hue)
    const [L, M, S] = [
      Number(l) + 0.3963377774 * a + 0.2158037573 * b,
      Number(l) - 0.1055613458 * a - 0.0638541728 * b,
      Number(l) - 0.0894841775 * a - 1.291485548 * b,
    ].map((value) => value ** 3)
    colors[name] = [
      4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
      -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
      -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
    ].map((value) => Math.min(1, Math.max(0, value)))
  }
  const same = `${css.slice(css.indexOf("\n:root {")).split("\n}")[0]}`
  for (const [, name, other] of same.matchAll(/--([\w-]+): var\(--([\w-]+)\)/g))
    if (colors[other]) colors[name] ??= colors[other]
  return colors
}

/** WCAG contrast ratio. */
function contrast(one: number[], two: number[]): number {
  const [light, dark] = [one, two]
    .map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b)
    .toSorted((a, b) => b - a)
  return (light + 0.05) / (dark + 0.05)
}

describe.each([
  ["light", ":root"],
  ["dark", ".dark"],
])("the %s theme", (_name, selector) => {
  const colors = theme(selector)

  it.each([
    ["foreground", "background"],
    ["popover-foreground", "popover"],
    ["primary-foreground", "primary"],
    ["secondary-foreground", "secondary"],
    ["accent-foreground", "accent"],
    ["muted-foreground", "background"],
    ["muted-foreground", "popover"],
    ["muted-foreground", "muted"],
    ["muted-foreground", "accent"],
    ["muted-foreground", "chrome"],
    ["muted-foreground", "sidebar"],
    ["destructive", "background"],
    ["destructive", "popover"],
    // Links, and those that are missing (destructive) or ambiguous (warning).
    ["primary", "background"],
    ["primary", "popover"],
    ["primary", "muted"],
    ["destructive", "muted"],
    ["warning", "background"],
    ["warning", "popover"],
    ["warning", "muted"],
  ])("has readable %s on %s", (text, surface) => {
    expect(contrast(colors[text], colors[surface])).toBeGreaterThanOrEqual(4.5)
  })

  it.each(["background", "popover"])("has a visible focus ring on %s", (on) => {
    expect(contrast(colors.ring, colors[on])).toBeGreaterThanOrEqual(3)
  })
})
