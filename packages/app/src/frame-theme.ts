import type { EngineTheme } from "@rocky/engine"

/** An sRGB colour, each channel 0–1, with its alpha. */
type Rgba = [r: number, g: number, b: number, alpha: number]

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?|none`

/** The arguments of a CSS colour function, with the alpha after `/` if any. */
function args(body: string): { values: string[]; alpha?: string } | undefined {
  const [main = "", alpha, extra] = body.split("/")
  if (extra !== undefined) return undefined
  const values = main
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
  // Legacy `rgba(r, g, b, a)` puts the alpha among the values.
  if (alpha === undefined && main.includes(",") && values.length === 4)
    return { values: values.slice(0, 3), alpha: values[3] }
  return { values, alpha: alpha?.trim() }
}

/** A number, a percentage of `percent`, or `none` (zero). */
function number(value: string | undefined, percent = 1): number {
  if (value === undefined || !new RegExp(`^(?:${NUMBER})$`, "i").test(value))
    return Number.NaN
  if (value === "none") return 0
  return value.endsWith("%")
    ? (Number.parseFloat(value) / 100) * percent
    : Number.parseFloat(value)
}

function alphaOf(value: string | undefined): number {
  return value === undefined ? 1 : number(value)
}

function encodeSrgb(linear: number): number {
  return linear <= 0.003_130_8
    ? 12.92 * linear
    : 1.055 * linear ** (1 / 2.4) - 0.055
}

function oklabToSrgb(
  l: number,
  a: number,
  b: number,
): [number, number, number] {
  const lCube = (l + 0.396_337_777_4 * a + 0.215_803_757_3 * b) ** 3
  const mCube = (l - 0.105_561_345_8 * a - 0.063_854_172_8 * b) ** 3
  const sCube = (l - 0.089_484_177_5 * a - 1.291_485_548 * b) ** 3
  return [
    encodeSrgb(
      4.076_741_662_1 * lCube -
        3.307_711_591_3 * mCube +
        0.230_969_929_2 * sCube,
    ),
    encodeSrgb(
      -1.268_438_004_6 * lCube +
        2.609_757_401_1 * mCube -
        0.341_319_396_5 * sCube,
    ),
    encodeSrgb(
      -0.004_196_086_3 * lCube -
        0.703_418_614_7 * mCube +
        1.707_614_701 * sCube,
    ),
  ]
}

function parse(color: string): Rgba | undefined {
  const text = color.trim().toLowerCase()

  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(text)?.[1]
  if (hex) {
    const full =
      hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex
    const channels =
      full.match(/../g)?.map((pair) => Number.parseInt(pair, 16) / 255) ?? []
    const [r = 0, g = 0, b = 0, alpha = 1] = channels
    return [r, g, b, alpha]
  }

  const call = /^([a-z-]+)\((.*)\)$/.exec(text)
  if (!call) return undefined
  const [, name, body = ""] = call
  const parsed = args(body)
  if (!parsed) return undefined
  const { values, alpha } = parsed

  let rgba: Rgba | undefined
  if ((name === "rgb" || name === "rgba") && values.length === 3) {
    const [r, g, b] = values.map((value) => number(value, 255) / 255)
    rgba = [r!, g!, b!, alphaOf(alpha)]
  } else if (name === "color" && values.length === 4) {
    const [space, ...channels] = values
    const [r, g, b] = channels.map((value) => number(value))
    if (space === "srgb") rgba = [r!, g!, b!, alphaOf(alpha)]
    else if (space === "srgb-linear")
      rgba = [encodeSrgb(r!), encodeSrgb(g!), encodeSrgb(b!), alphaOf(alpha)]
  } else if (name === "oklab" && values.length === 3) {
    const l = number(values[0])
    const a = number(values[1], 0.4)
    const b = number(values[2], 0.4)
    rgba = [...oklabToSrgb(l, a, b), alphaOf(alpha)]
  } else if (name === "oklch" && values.length === 3) {
    const l = number(values[0])
    const chroma = number(values[1], 0.4)
    const hue = (number(values[2]?.replace(/deg$/, "")) * Math.PI) / 180
    rgba = [
      ...oklabToSrgb(l, chroma * Math.cos(hue), chroma * Math.sin(hue)),
      alphaOf(alpha),
    ]
  }
  return rgba?.every(Number.isFinite) ? rgba : undefined
}

function channelHex(value: number): string {
  const byte = Math.round(Math.min(1, Math.max(0, value)) * 255)
  return byte.toString(16).padStart(2, "0")
}

/**
 * A CSS colour as `#rrggbb`, the form the engine's theme takes. A translucent
 * colour is laid over `background` (itself `#rrggbb`), as it would be on
 * screen. Takes the colour syntaxes browsers compute to: hex, `rgb()`,
 * `color(srgb …)`, `oklab()` and `oklch()`.
 */
export function cssColorToHex(
  color: string,
  background: string,
): string | undefined {
  const rgba = parse(color)
  const under = parse(background)
  if (!rgba || !under) return undefined
  const [r, g, b, alpha] = rgba
  const opacity = Math.min(1, Math.max(0, alpha))
  return `#${[r, g, b]
    .map((channel, i) =>
      channelHex(channel * opacity + under[i]! * (1 - opacity)),
    )
    .join("")}`
}

/** The engine slot's custom property, e.g. `surface2` → `--typst-color-surface-2`. */
function tokenFor(slot: keyof EngineTheme): string {
  return `--typst-color-${slot.replace(/[A-Z\d]/g, (c) => `-${c.toLowerCase()}`)}`
}

/**
 * The colours frames are typeset in, read from the `--typst-color-*` tokens in
 * effect at `element`. The note view maps those tokens to the app's theme
 * tokens, so frames follow light and dark mode and any restyling of them. A
 * token the browser cannot resolve keeps the `fallback` colour.
 */
export function frameTheme(
  element: Element,
  fallback: EngineTheme,
): EngineTheme {
  // A probe resolves `var()` and `color-mix()` to a computed colour.
  const probe = document.createElement("span")
  probe.hidden = true
  element.append(probe)
  try {
    const resolve = (slot: keyof EngineTheme) => {
      probe.style.color = ""
      probe.style.color = `var(${tokenFor(slot)})`
      return getComputedStyle(probe).color
    }
    const surface =
      cssColorToHex(resolve("surface"), fallback.surface) ?? fallback.surface
    const theme = { ...fallback, surface }
    for (const slot of Object.keys(fallback) as (keyof EngineTheme)[]) {
      if (slot === "surface") continue
      theme[slot] = cssColorToHex(resolve(slot), surface) ?? fallback[slot]
    }
    return theme
  } finally {
    probe.remove()
  }
}

/**
 * The colour of one of the app's tokens in effect at `element`, as `#rrggbb`
 * over `background`; undefined when it has none (or outside the page).
 */
export function tokenColor(
  element: Element,
  token: `--${string}`,
  background: string,
): string | undefined {
  const probe = document.createElement("span")
  probe.hidden = true
  element.append(probe)
  try {
    // An unset token must not inherit the text's colour.
    probe.style.color = `var(${token}, transparent)`
    const color = getComputedStyle(probe).color
    if (color === "rgba(0, 0, 0, 0)" || color === "transparent")
      return undefined
    return cssColorToHex(color, background)
  } finally {
    probe.remove()
  }
}
