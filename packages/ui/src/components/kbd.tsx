import type { ComponentProps } from "react"

import { cn } from "cn"

/** A key combination, such as `Ctrl+O`. */
export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "bg-muted text-muted-foreground shrink-0 rounded-sm border px-1.5 py-0.5 font-sans text-xs leading-none whitespace-nowrap",
        className,
      )}
      {...props}
    />
  )
}
