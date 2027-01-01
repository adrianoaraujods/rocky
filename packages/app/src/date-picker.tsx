import { focusQuietly } from "@rocky/ui/components/autocomplete"
import { Button } from "@rocky/ui/components/button"
import { Calendar } from "@rocky/ui/components/calendar"
import { Input } from "@rocky/ui/components/input"
import { Popover } from "@rocky/ui/components/popover"
import { CalendarIcon } from "lucide-react"
import { type RefObject, useId, useRef, useState } from "react"

import { DayDate, readIsoDate, readTime, writeIsoDate } from "./iso-date.ts"

// The years that a full ISO date can say.
const FIRST_MONTH = DayDate.of("0000-01-01")
const LAST_MONTH = DayDate.of("9999-12-01")
// Makes the calendar's own dates like those it is given.
const DAYS = { newDate: DayDate.at, today: DayDate.today }

export type DatePickerProps = {
  /** What the date is of, for the names of the button and what it opens. */
  name: string
  /** The date, or "" for none yet. */
  value: string
  /** False when the date has no time. */
  timed?: boolean
  /** The field that holds the date as text, which takes focus once cleared. */
  field: RefObject<HTMLInputElement | null>
  /** Called with the date that was picked, or "" when it was cleared. */
  onPick: (value: string) => void
  /**
   * Called with the date as its time is typed, before it is entered, and with
   * the one there was when what is typed is no time or is given up.
   */
  onType: (value: string) => void
  /** Enters what was typed; `retry` when the user asks for it with Enter. */
  onEnter?: (retry: boolean) => void
}

/**
 * A button that opens a calendar with a time field, for the date in a text
 * field. A date without a time stays so until one is typed.
 */
export function DatePicker({
  name,
  value,
  timed = true,
  field,
  onPick,
  onType,
  onEnter,
}: DatePickerProps) {
  const timeId = useId()
  const errorId = useId()
  const content = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  // The time while it is typed, and the one it was typed over.
  const [typed, setTyped] = useState<{ text: string; over?: string }>()
  const [refused, setRefused] = useState(false)

  const label = `Pick a date for ${name}`
  const date = readIsoDate(value)
  const selected = date && DayDate.of(date.day)
  const now = DayDate.today()
  const time = typed && readTime(typed.text)
  const problem =
    !typed || typed.text.trim() === ""
      ? undefined
      : time === undefined
        ? "Write the time as 14:30, or leave it empty."
        : date
          ? undefined
          : "Pick the day of this time."

  const show = (next: boolean) => {
    setOpen(next)
    setTyped(undefined)
    setRefused(false)
  }
  const typeTime = (text: string) => {
    const over = typed ? typed.over : date?.time
    setTyped({ text, over })
    setRefused(false)
    if (!date) return
    const next = text.trim() === "" ? undefined : (readTime(text) ?? over)
    onType(writeIsoDate({ day: date.day, time: next }))
  }
  const pickDay = (day: string) => {
    onPick(writeIsoDate({ day, time: date ? date.time : time }))
    // The day is taken, but not what was typed beside it.
    if (typed && typed.text.trim() !== "" && time === undefined)
      setRefused(true)
    else show(false)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (details.reason === "escape-key") {
          if (typed && date)
            onType(writeIsoDate({ day: date.day, time: typed.over }))
        } else if (!next && problem) {
          // Closed, it would drop what was typed without a word.
          details.cancel()
          return setRefused(true)
        }
        show(next)
      }}
      label={label}
      initialFocus={() =>
        content.current?.querySelector<HTMLElement>(
          "[data-day] button[tabindex='0']",
        ) ?? true
      }
      trigger={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title={label}
          className="text-muted-foreground"
        >
          <CalendarIcon />
        </Button>
      }
    >
      <div ref={content} className="flex w-fit flex-col gap-3 p-3">
        <Calendar
          mode="single"
          required
          dateLib={DAYS}
          today={now}
          defaultMonth={selected ?? now}
          startMonth={FIRST_MONTH}
          endMonth={LAST_MONTH}
          selected={selected}
          onSelect={(picked) => pickDay(new DayDate(picked).day)}
        />
        {(timed || value !== "") && (
          <div className="flex items-center gap-2 border-t pt-3">
            {timed && (
              <>
                <label
                  htmlFor={timeId}
                  className="text-muted-foreground text-sm"
                >
                  Time
                </label>
                <Input
                  id={timeId}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="hh:mm"
                  value={typed?.text ?? date?.time ?? ""}
                  aria-invalid={(refused && problem !== undefined) || undefined}
                  aria-describedby={refused && problem ? errorId : undefined}
                  className="w-24 tabular-nums"
                  onChange={(event) => typeTime(event.currentTarget.value)}
                  onBlur={() => {
                    if (!typed || !date || problem) return
                    setTyped(undefined)
                    onEnter?.(false)
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing)
                      return
                    if (problem) return setRefused(true)
                    onEnter?.(true)
                    show(false)
                  }}
                />
              </>
            )}
            {value !== "" && (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto"
                onClick={() => {
                  // Its button may go with the date.
                  focusQuietly(field.current)
                  show(false)
                  onPick("")
                }}
              >
                Clear
              </Button>
            )}
          </div>
        )}
        {refused && problem && (
          <p id={errorId} role="alert" className="text-destructive text-xs">
            {problem}
          </p>
        )}
      </div>
    </Popover>
  )
}
