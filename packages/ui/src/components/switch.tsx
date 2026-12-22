import type { ComponentProps } from "react"

import { cn } from "cn"

export type SwitchProps = Omit<
  ComponentProps<"input">,
  "type" | "role" | "onChange" | "checked"
> & {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

/**
 * An on/off switch: a native checkbox, so forms, labels and the keyboard work
 * as they always do. The thumb slides for a pointer and jumps for a key press.
 */
export function Switch({
  className,
  checked,
  onCheckedChange,
  ...props
}: SwitchProps) {
  return (
    <input
      type="checkbox"
      role="switch"
      data-slot="switch"
      aria-checked={checked}
      checked={checked}
      onChange={(event) => onCheckedChange(event.target.checked)}
      className={cn(
        "relative h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full border border-muted-foreground transition-[background-color,border-color] duration-(--duration-fast) outline-none checked:border-primary checked:bg-primary",
        "before:absolute before:top-0.5 before:left-0.5 before:size-4.5 before:rounded-full before:bg-muted-foreground checked:before:bg-primary-foreground before:content-['']",
        "checked:before:translate-x-4 motion-safe:not-focus-visible:before:transition-[translate] before:duration-(--duration-fast) before:ease-(--ease-out-strong)",
        "focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40",
        className,
      )}
      {...props}
    />
  )
}
