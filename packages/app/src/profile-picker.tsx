import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"

import { PROFILES, type Profile } from "./profiles.ts"

export type ProfilePickerProps = {
  open: boolean
  /** A profile was picked; undefined when the dialog was closed instead. */
  onChoose: (profile: Profile | undefined) => void
}

/**
 * Offered when a vault is created or first opened (issue #106): the user
 * picks a profile, which writes ordinary workspace settings once. Closing
 * the dialog keeps the default settings.
 */
export function ProfilePicker({ open, onChoose }: ProfilePickerProps) {
  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onChoose(undefined)
      }}
      title="Choose a profile"
    >
      <p className="text-muted-foreground text-sm">
        A profile sets this vault's starting settings. You can change each of
        them later in the workspace settings.
      </p>
      <ul className="flex flex-col gap-2">
        {PROFILES.map((profile) => (
          <li key={profile.id}>
            <Button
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
    </AppDialog>
  )
}
