/**
 * Numbers a `.csv` file holds as they show: dates, times, percentages and
 * amounts of money. A cell has such a number with a format; a file has only
 * text, which has to say the same number again. Reads and writes with
 * Univer's own formatter, so it is the text the user sees.
 */
import { getNumfmtParseValueFilter, numfmt } from "@univerjs/presets"

/** A number and the format it shows in. */
export type Formatted = { v: number; numberFormat: string }

type Kind = "date" | "time" | "percent" | "currency"

const KINDS: Partial<Record<string, Kind>> = {
  date: "date",
  datetime: "date",
  time: "time",
  percent: "percent",
  currency: "currency",
}

const DAY_SECONDS = 86_400
/** Half a millisecond, in days. */
const TIME_TOLERANCE = 0.0005 / DAY_SECONDS
/** Days a time without a date can count; past a year it is one of a date. */
const MAX_DURATION = 366

function show(value: number, numberFormat: string): string {
  return numfmt
    .format(numberFormat, value, { locale: "en", throws: false })
    .trim()
}

function kindOf(numberFormat: string): Kind | undefined {
  return KINDS[numfmt.getFormatInfo(numberFormat).type]
}

/** Whether a number in this format is written as it shows. */
export function isWrittenAsShown(numberFormat: string | undefined): boolean {
  return numberFormat !== undefined && kindOf(numberFormat) !== undefined
}

/** A number without the noise of the arithmetic that made it. */
function rounded(value: number): number {
  return Number(value.toPrecision(15))
}

/** The days in hours and minutes, which may be more than a day has. */
function durationIn(text: string): number | undefined {
  const match = /^(\d+):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?$/.exec(text)
  if (!match) return undefined
  const [, hours, minutes, seconds = 0] = match
  return (
    (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) /
    DAY_SECONDS
  )
}

/** The number `text` stands for when it is typed in a cell. */
function numberIn(text: string, kind: Kind): number | undefined {
  if (kind === "currency") {
    // Univer reads few of the currencies it can show; the digits tell. Without
    // any (a format can hide a zero) the text says nothing.
    if (!/\d/.test(text)) return undefined
    const amount = Number(text.replace(/[^\d.-]/g, ""))
    return /\(.*\)/.test(text) ? -amount : amount
  }
  return (
    (kind === "time" ? durationIn(text) : undefined) ??
    (getNumfmtParseValueFilter(text)?.v as number | undefined)
  )
}

function standsFor(text: string, value: number, kind: Kind): boolean {
  const read = numberIn(text, kind)
  if (read === undefined) return false
  return kind === "date" || kind === "time"
    ? Math.abs(read - value) < TIME_TOLERANCE
    : rounded(read) === rounded(value)
}

/** `value` in full, in the ways to write its kind, the shortest first. */
function inFull(value: number, numberFormat: string, kind: Kind): string[] {
  if (kind === "percent") return [`${rounded(value * 100)}%`]
  if (kind === "currency") {
    const decimals = /\.(\d+)$/.exec(String(value))?.[1]?.length ?? 0
    const [positive = ""] = numberFormat.split(";")
    // The last digit, and not one in a locale's code (`[$€-407]`).
    const digits = /0(\.0+)?(?![^[]*\])(?!.*0(?![^[]*\]))/
    const places = decimals > 0 ? `.${"0".repeat(decimals)}` : ""
    return [show(value, positive.replace(digits, `0${places}`))]
  }
  const formats =
    kind === "time" && value >= 0 && value < MAX_DURATION
      ? ["[h]:mm:ss", "[h]:mm:ss.000"]
      : ["yyyy-mm-dd", "yyyy-mm-dd hh:mm:ss", "yyyy-mm-dd hh:mm:ss.000"]
  return formats.map((format) => show(value, format))
}

/**
 * The text a file has for `value`: as it shows, or in full where that would
 * say another number (a hidden time, rounded decimals, a day before its
 * month). Nothing for a format that only says how many digits to show.
 */
export function writeFormatted({
  v,
  numberFormat,
}: Formatted): string | undefined {
  const kind = kindOf(numberFormat)
  if (!kind) return undefined
  return [show(v, numberFormat), ...inFull(v, numberFormat, kind)].find(
    (text) => standsFor(text, v, kind),
  )
}

/** Year first: whether `01/02/2024` is in January or February, no one can tell. */
const DATE = /^\d{4}([-/])\d\d?\1\d\d?( \d\d?:\d\d(:\d\d(\.\d{3})?)?)?$/
const TIME = /^(\d+:\d\d(:\d\d(\.\d{3})?)?|\d\d?:\d\d(:\d\d)? [AP]M)$/
const PERCENT = /^-?\d+(\.\d+)?%$/
const MONEY = /^-?([$€£¥]\d[\d,]*(\.\d+)?|\d+(\.\d+)?[$€£¥])$/

/** What Univer makes of `text`, and of a duration past a day, which it cannot read. */
function parseTyped(text: string): Partial<Formatted> {
  const duration = TIME.test(text) ? durationIn(text) : undefined
  if (duration !== undefined && duration >= 1)
    return {
      v: duration,
      numberFormat: text.split(":").length > 2 ? "[h]:mm:ss" : "[h]:mm",
    }
  const read = getNumfmtParseValueFilter(text)
  return typeof read?.v === "number" && read.z
    ? { v: read.v, numberFormat: read.z }
    : {}
}

function parse(text: string): Formatted | undefined {
  const isAmount = PERCENT.test(text) || MONEY.test(text)
  if (!isAmount && !DATE.test(text) && !TIME.test(text)) return undefined
  const read = parseTyped(text)
  if (read.v === undefined || !read.numberFormat) return undefined
  const decimals = /\.(\d+)/.exec(text)?.[1]?.length ?? 0
  const fraction = decimals > 0 ? `.${"0".repeat(decimals)}` : ""
  const numberFormat = isAmount
    ? read.numberFormat.replace(/0(\.0+)?([^\d.]?)$/, `0${fraction}$2`)
    : read.numberFormat + fraction
  const v = isAmount ? rounded(read.v) : read.v
  return show(v, numberFormat) === text ? { v, numberFormat } : undefined
}

/** A file repeats its dates, and is read again after every edit. */
const known = new Map<string, Formatted | undefined>()
const MAX_KNOWN = 20_000

/** The formatted number `text` is, if it is one that shows exactly so. */
export function readFormatted(text: string): Formatted | undefined {
  // Every one of them starts with a digit, a sign or a currency.
  if (!/^[-\d$€£¥]/.test(text) || !/[-/:%$€£¥]/.test(text)) return undefined
  if (known.has(text)) return known.get(text)
  if (known.size >= MAX_KNOWN) known.clear()
  const formatted = parse(text)
  known.set(text, formatted)
  return formatted
}
