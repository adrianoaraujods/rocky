type Rgb = [number, number, number]

/** The contrast that WCAG asks of text. */
const ENOUGH = 4.5

/** `#rrggbb` as its three parts; undefined for anything else. */
function parse(color: string | undefined): Rgb | undefined {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return undefined
  const [red, green, blue] = [1, 3, 5].map((at) =>
    Number.parseInt(color.slice(at, at + 2), 16),
  ) as Rgb
  return [red, green, blue]
}

const write = (color: Rgb) =>
  `#${color.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`

function lightness(color: Rgb): number {
  const [red, green, blue] = color.map((part) => {
    const share = part / 255
    return share <= 0.040_45 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4
  }) as Rgb
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function contrast(one: Rgb, other: Rgb): number {
  const [a, b] = [lightness(one), lightness(other)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** `color` if it is one, `#rrggbb`, so that nothing else gets into a style. */
export const checkedColor = (color: string | undefined): string | undefined => {
  const parsed = parse(color)
  return parsed && write(parsed)
}

/**
 * `color` for text on `ground`, darker or lighter as far as it must be to be
 * read there; black or white without a colour. Both are `#rrggbb`.
 */
export function readableOn(ground: string, color?: string): string {
  const under = parse(ground) ?? [255, 255, 255]
  const [black, white]: Rgb[] = [
    [0, 0, 0],
    [255, 255, 255],
  ]
  const end =
    contrast(black!, under) >= contrast(white!, under) ? black! : white!
  const from = parse(color) ?? end
  for (let step = 0; step < 10; step++) {
    const mixed = from.map(
      (part, at) => part + ((end[at] ?? 0) - part) * (step / 10),
    ) as Rgb
    if (contrast(mixed.map(Math.round) as Rgb, under) >= ENOUGH)
      return write(mixed)
  }
  return write(end)
}
