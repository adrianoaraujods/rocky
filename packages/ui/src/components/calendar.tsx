import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import type { ComponentProps } from "react"
import { DayPicker, type DayPickerProps } from "react-day-picker"

import { cn } from "cn"
import { buttonVariants } from "./button.tsx"

const NAV_BUTTON = cn(
  buttonVariants({ variant: "ghost" }),
  "size-(--cell-size) p-0 aria-disabled:pointer-events-none aria-disabled:opacity-50",
)

function Chevron({
  orientation,
  className,
}: {
  orientation?: "up" | "down" | "left" | "right"
  className?: string
}) {
  const Icon = orientation === "left" ? ChevronLeftIcon : ChevronRightIcon
  return <Icon className={cn("size-4", className)} aria-hidden />
}

/**
 * shadcn's calendar, for one month at a time. The arrow keys move by day and
 * week, Page Up and Page Down by month, and with Shift by year.
 */
export function Calendar({
  className,
  classNames,
  ...props
}: DayPickerProps & ComponentProps<typeof DayPicker>) {
  return (
    <DayPicker
      showOutsideDays
      className={cn(
        "[--cell-size:--spacing(8)] pointer-coarse:[--cell-size:--spacing(10)]",
        className,
      )}
      classNames={{
        root: "w-fit",
        months: "relative",
        month: "flex flex-col gap-2",
        nav: "absolute inset-x-0 top-0 flex items-center justify-between",
        button_previous: NAV_BUTTON,
        button_next: NAV_BUTTON,
        month_caption:
          "flex h-(--cell-size) items-center justify-center px-(--cell-size)",
        caption_label: "text-sm font-medium select-none",
        month_grid: "border-collapse",
        weekdays: "flex",
        weekday:
          "text-muted-foreground w-(--cell-size) text-xs font-normal select-none",
        week: "mt-1 flex",
        day: "group/day size-(--cell-size) p-0 text-center select-none",
        day_button: cn(
          buttonVariants({ variant: null }),
          "size-full p-0 tabular-nums",
          "group-not-data-today/day:font-normal",
          "group-not-data-selected/day:group-data-outside/day:text-muted-foreground",
          "group-not-data-selected/day:group-data-today/day:bg-accent",
          "group-not-data-selected/day:hover:bg-accent",
          "group-data-selected/day:bg-primary group-data-selected/day:text-primary-foreground group-data-selected/day:hover:bg-primary/80",
        ),
        ...classNames,
      }}
      components={{ Chevron }}
      {...props}
    />
  )
}
