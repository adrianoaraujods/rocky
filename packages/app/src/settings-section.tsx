import { type ReactNode, useId } from "react"

/** A titled group of controls, with a line of help under its title. */
export function Section({
  title,
  help,
  children,
}: {
  title: string
  help?: string
  children: ReactNode
}) {
  const helpId = useId()
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-1"
      aria-describedby={help && helpId}
    >
      <legend className="font-medium">{title}</legend>
      {help && (
        <p id={helpId} className="text-muted-foreground pb-1 text-xs">
          {help}
        </p>
      )}
      {children}
    </fieldset>
  )
}
