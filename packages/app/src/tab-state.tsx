import { Button } from "@rocky/ui/components/button"
import { CircleAlertIcon, LoaderCircleIcon } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"

import { describeSave, type SaveState } from "./use-autosave.ts"

/** How long a tab loads before it says so: a quick load shows no spinner. */
export const LOADING_DELAY_MS = 200

/** The message of anything thrown, without a bare "Error:" in front. */
export function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Shows `children` only once what they tell of has taken a noticeable time. */
export function AfterDelay({
  ms = LOADING_DELAY_MS,
  children,
}: {
  ms?: number
  children: ReactNode
}) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), ms)
    return () => clearTimeout(timer)
  }, [ms])
  return shown ? children : null
}

/**
 * A tab whose content is on its way. It lies over the content's place (the
 * nearest positioned ancestor), so nothing moves when it goes.
 */
export function TabLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <AfterDelay>
      <output className="text-muted-foreground pointer-events-none absolute inset-0 flex items-center justify-center gap-2 p-4 text-sm">
        <LoaderCircleIcon
          aria-hidden
          className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
        />
        {label}
      </output>
    </AfterDelay>
  )
}

/** A tab that cannot show its content: what happened and what to do. */
export function TabError({
  title,
  detail,
  onRetry,
}: {
  title: string
  detail: string
  onRetry?: () => void
}) {
  return (
    <div className="flex size-full items-center justify-center overflow-auto p-4">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center text-sm">
        <CircleAlertIcon aria-hidden className="text-destructive size-5" />
        <div role="alert" className="flex flex-col gap-1 wrap-anywhere">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground">{detail}</p>
        </div>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    </div>
  )
}

/** A problem in a tab whose content still shows, in a strip above it. */
export function TabNotice({
  children,
  onRetry,
  retry = "Try again",
  onDiscard,
}: {
  children: ReactNode
  onRetry?: () => void
  /** What `onRetry` does. */
  retry?: string
  onDiscard?: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-sm">
      <p role="alert" className="text-destructive min-w-0 flex-1 wrap-anywhere">
        {children}
      </p>
      {onRetry && (
        <Button type="button" variant="outline" size="xs" onClick={onRetry}>
          {retry}
        </Button>
      )}
      {onDiscard && (
        <Button type="button" variant="ghost" size="xs" onClick={onDiscard}>
          Discard
        </Button>
      )}
    </div>
  )
}

/**
 * Why the last save failed. The edits are kept, and keep their tab, until they
 * are saved or discarded.
 */
export function SaveFailure({
  save,
  onRetry,
  retry,
  onDiscard,
}: {
  save: SaveState
  onRetry: () => void
  retry?: string
  onDiscard: () => void
}) {
  if (save.status !== "failed") return null
  return (
    <TabNotice onRetry={onRetry} retry={retry} onDiscard={onDiscard}>
      {describeSave(save)}. Your edits are still in this tab.
    </TabNotice>
  )
}

/**
 * Why an edit in the properties panel is not in the note. It keeps its tab too,
 * until it is made again or discarded.
 */
export function RefusedProperties({
  reason,
  onDiscard,
}: {
  reason: string | undefined
  onDiscard: () => void
}) {
  if (reason === undefined) return null
  return (
    <TabNotice onDiscard={onDiscard}>
      An edit to the properties could not be saved: {reason}. Try it again
      below, or discard it.
    </TabNotice>
  )
}
