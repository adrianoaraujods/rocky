/** A full ISO date, and the time beside it when it has one. */
export type IsoDate = {
  /** `2026-12-24` */
  day: string
  /** `14:30` or `14:30:15`, in no time zone. */
  time?: string
}

const TIME = "(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?"
const DATE = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})(?:T(${TIME}))?$`)

/**
 * `text` as a date, or nothing when it is anything else: a day that does not
 * exist, or a time with a time zone, included.
 */
export function readIsoDate(text: string): IsoDate | undefined {
  const [, day, time] = DATE.exec(text) ?? []
  if (day === undefined) return undefined
  const date = DayDate.of(day)
  // Some engines read February 30 as March 2.
  if (Number.isNaN(date.getTime()) || date.day !== day) return undefined
  return time === undefined ? { day } : { day, time }
}

export function writeIsoDate({ day, time }: IsoDate): string {
  return time === undefined ? day : `${day}T${time}`
}

/**
 * A time as people type it (`9:05`, `1430`) in the form it is written, or
 * nothing when it is not one.
 */
export function readTime(typed: string): string | undefined {
  const text = typed.trim()
  const parts =
    /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text) ??
    /^(\d{2})(\d{2})(\d{2})?$/.exec(text)
  if (!parts) return undefined
  const time = parts
    .slice(1)
    .filter((part) => part !== undefined)
    .map((part) => part.padStart(2, "0"))
    .join(":")
  return new RegExp(`^${TIME}$`).test(time) ? time : undefined
}

/**
 * The `Date` that stands for a day in a calendar: its midnight in UTC, which it
 * gives as its local time too. In a system's own time zone some days have no
 * midnight, and Samoa's 2011-12-30 does not exist.
 */
export class DayDate extends Date {
  static of(day: string): DayDate {
    return new DayDate(`${day}T00:00:00Z`)
  }
  /** As `new Date(year, month, date)`, but for years before 100 too. */
  static at(year: number, month: number, date: number): DayDate {
    const day = new DayDate(0)
    day.setUTCFullYear(year, month, date)
    return day
  }
  /** The day it is where the user is. */
  static today(): DayDate {
    const now = new Date()
    return DayDate.at(now.getFullYear(), now.getMonth(), now.getDate())
  }

  /** The day in ISO format. */
  get day(): string {
    return this.toISOString().slice(0, 10)
  }

  override getTimezoneOffset = () => 0
  override getFullYear = () => this.getUTCFullYear()
  override getMonth = () => this.getUTCMonth()
  override getDate = () => this.getUTCDate()
  override getDay = () => this.getUTCDay()
  override getHours = () => this.getUTCHours()
  override getMinutes = () => this.getUTCMinutes()
  override getSeconds = () => this.getUTCSeconds()
  override getMilliseconds = () => this.getUTCMilliseconds()
  override setFullYear = (
    ...parts: Parameters<Date["setUTCFullYear"]>
  ): number => this.setUTCFullYear(...parts)
  override setMonth = (...parts: Parameters<Date["setUTCMonth"]>): number =>
    this.setUTCMonth(...parts)
  override setDate = (date: number) => this.setUTCDate(date)
  override setHours = (...parts: Parameters<Date["setUTCHours"]>): number =>
    this.setUTCHours(...parts)
}
