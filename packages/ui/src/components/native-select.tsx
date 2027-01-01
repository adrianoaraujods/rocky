import type { ComponentProps } from "react"

import { cn } from "cn"

/** The browser's own list of choices, which a phone shows its own way. */
export function NativeSelect({
  className,
  ...props
}: ComponentProps<"select">) {
  return (
    <select
      data-slot="native-select"
      className={cn(
        "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full min-w-0 rounded-md border px-2 text-sm outline-none focus-visible:ring-3 disabled:opacity-50 pointer-coarse:h-9",
        className,
      )}
      {...props}
    />
  )
}
