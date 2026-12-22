import {
  BookOpenIcon,
  CodeIcon,
  Columns2Icon,
  type LucideIcon,
  PencilLineIcon,
} from "lucide-react"

import { ToolbarButton } from "./tab-toolbar.tsx"
import type { ViewMode } from "./view-mode.ts"

const all: { mode: ViewMode; label: string; icon: LucideIcon }[] = [
  { mode: "live", label: "Live preview", icon: PencilLineIcon },
  { mode: "source", label: "Source", icon: CodeIcon },
  { mode: "side-by-side", label: "Side by side", icon: Columns2Icon },
  { mode: "read", label: "Read", icon: BookOpenIcon },
]

export type ViewModeSwitchProps<Mode extends ViewMode> = {
  mode: Mode
  /** The modes the document type has; all of them when omitted. */
  modes?: readonly Mode[]
  onChange: (mode: Mode) => void
}

/** Toggle buttons that switch a note between its view modes. */
export function ViewModeSwitch<Mode extends ViewMode>({
  mode,
  modes,
  onChange,
}: ViewModeSwitchProps<Mode>) {
  const offered = all.filter(
    (option): option is typeof option & { mode: Mode } =>
      !modes || (modes as readonly ViewMode[]).includes(option.mode),
  )
  return (
    <fieldset className="flex shrink-0 gap-0.5">
      <legend className="sr-only">View</legend>
      {offered.map(({ mode: option, label, icon }) => (
        <ToolbarButton
          key={option}
          label={label}
          icon={icon}
          pressed={option === mode}
          onClick={() => onChange(option)}
        />
      ))}
    </fieldset>
  )
}
