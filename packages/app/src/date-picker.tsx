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
  /** The field that holds the date as text, which takes focus once cleared. */
  field: RefObject<HTMLInputElement | null>
  /** Called with the date that was picked, or "" when it was cleared. */
  onPick: (value: string) => void
  /** Called with the date as its time is typed, before it is entered. */
  onType: (value: string) => void
  /** Enters what was typed; `retry` when the user asks for it with Enter. */
  onEnter?: (retry: boolean) => void
  /** Drops what was typed and not entered. */
  onUndo?: () => void
}

/**
 * A button that opens a calendar with a time field, for the date in a text
 * field. A date without a time stays so until one is typed.
 */
export function DatePicker(props: DatePickerProps) {
  const { name, onUndo } = props
  const [open, setOpen] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const label = `Pick a date for ${name}`
  return (
    <Popover
      open={open}
      onOpenChange={(next, { reason }) => {
        if (reason === "escape-key") onUndo?.()
        setOpen(next)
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
        <DatePickerContent {...props} onClose={() => setOpen(false)} />
      </div>
    </Popover>
  )
}

function DatePickerContent({
  value,
  field,
  onPick,
  onType,
  onEnter,
  onClose,
}: DatePickerProps & { onClose: () => void }) {
  const timeId = useId()
  const errorId = useId()
  const date = readIsoDate(value)
  const selected = date && DayDate.of(date.day)
  const now = DayDate.today()
  // The time while it is typed, and the value it was typed over, which stands
  // for as long as what is typed is no time.
  const [typed, setTyped] = useState<{ text: string; over: string }>()
  const [refused, setRefused] = useState(false)
  const typedTime = typed && readTime(typed.text)
  const half = typed && typed.text.trim() !== "" && typedTime === undefined

  const typeTime = (text: string) => {
    const over = typed?.over ?? value
    setTyped({ text, over })
    setRefused(false)
    if (!date) return
    const time = readTime(text)
    onType(
      time !== undefined || text.trim() === ""
        ? writeIsoDate({ day: date.day, time })
        : over,
    )
  }
  const enterTime = (retry: boolean) => {
    if (half) return setRefused(true)
    // Without a day there is no date yet: the time waits for it.
    if (!date) return
    setTyped(undefined)
    onEnter?.(retry)
    if (retry) onClose()
  }

  return (
    <>
      <Calendar
        mode="single"
        required
        dateLib={DAYS}
        today={now}
        defaultMonth={selected ?? now}
        startMonth={FIRST_MONTH}
        endMonth={LAST_MONTH}
        selected={selected}
        onSelect={(picked) => {
          onClose()
          onPick(
            writeIsoDate({
              day: new DayDate(picked).day,
              time: date?.time ?? typedTime,
            }),
          )
        }}
      />
      <div className="flex items-center gap-2 border-t pt-3">
        <label htmlFor={timeId} className="text-muted-foreground text-sm">
          Time
        </label>
        <Input
          id={timeId}
          inputMode="numeric"
          autoComplete="off"
          placeholder="hh:mm"
          value={typed?.text ?? date?.time ?? ""}
          aria-invalid={refused || undefined}
          aria-describedby={refused ? errorId : undefined}
          className="w-24 tabular-nums"
          onChange={(event) => typeTime(event.currentTarget.value)}
          onBlur={() => typed && enterTime(false)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing)
              enterTime(true)
          }}
        />
        {value !== "" && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => {
              // Its button may go with the date.
              field.current?.focus()
              onClose()
              onPick("")
            }}
          >
            Clear
          </Button>
        )}
      </div>
      {refused && (
        <p id={errorId} role="alert" className="text-destructive text-xs">
          Write the time as 14:30.
        </p>
      )}
    </>
  )
}
