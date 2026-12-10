import { Button } from "@rocky/ui/components/button"
import {
  BookOpenIcon,
  CodeIcon,
  Columns2Icon,
  type LucideIcon,
  PencilLineIcon,
} from "lucide-react"

import type { ViewMode } from "./view-mode.ts"

const modes: { mode: ViewMode; label: string; icon: LucideIcon }[] = [
  { mode: "live", label: "Live preview", icon: PencilLineIcon },
  { mode: "source", label: "Source", icon: CodeIcon },
  { mode: "side-by-side", label: "Side by side", icon: Columns2Icon },
  { mode: "read", label: "Read", icon: BookOpenIcon },
]

export type ViewModeSwitchProps = {
  mode: ViewMode
  onChange: (mode: ViewMode) => void
}

/** Toggle buttons that switch a note between its view modes. */
export function ViewModeSwitch({ mode, onChange }: ViewModeSwitchProps) {
  return (
    <fieldset className="flex gap-1">
      <legend className="sr-only">View</legend>
      {modes.map(({ mode: option, label, icon: Icon }) => (
        <Button
          key={option}
          variant={option === mode ? "secondary" : "ghost"}
          size="icon"
          aria-label={label}
          aria-pressed={option === mode}
          title={label}
          onClick={() => onChange(option)}
        >
          <Icon />
        </Button>
      ))}
    </fieldset>
  )
}
