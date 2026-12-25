import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"

import { useRef } from "react"

import { PROFILES, type Profile } from "./profiles.ts"

export type ProfilePickerProps = {
  open: boolean
  /** A profile was picked; undefined when the dialog was closed instead. */
  onChoose: (profile: Profile | undefined) => void
}

/**
 * Offered when a vault is created or first opened (issue #106): the user
 * picks a profile, which writes ordinary workspace settings once. Skipping
 * or closing the dialog keeps the default settings.
 */
export function ProfilePicker({ open, onChoose }: ProfilePickerProps) {
  const first = useRef<HTMLButtonElement>(null)
  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onChoose(undefined)
      }}
      title="Choose a profile"
      initialFocus={first}
    >
      <p className="text-muted-foreground text-sm">
        A profile sets this vault's starting settings. You can change each of
        them later in the workspace settings.
      </p>
      <ul className="flex flex-col gap-2">
        {PROFILES.map((profile, index) => (
          <li key={profile.id}>
            <Button
              ref={index === 0 ? first : undefined}
              variant="outline"
              className="h-auto w-full flex-col items-start gap-0.5 py-2 text-left whitespace-normal"
              onClick={() => onChoose(profile)}
            >
              <span className="font-medium">{profile.name}</span>
              <span className="text-muted-foreground text-xs font-normal">
                {profile.description}
              </span>
            </Button>
          </li>
        ))}
      </ul>
      <Button
        variant="ghost"
        className="self-end"
        onClick={() => onChoose(undefined)}
      >
        Skip and keep the defaults
      </Button>
    </AppDialog>
  )
}
