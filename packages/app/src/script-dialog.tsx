import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"
import { useEffect, useRef, useState } from "react"

/** What the dialog of a template's script is open for: to ask, or to wait. */
export type ScriptShown = {
  /** The script's path. */
  script: string
} & (
  | {
      asks: {
        text: string
        /** The program that will run it. */
        program: string
        answer: (allowed: boolean) => void
      }
      cancel?: undefined
    }
  | { asks?: undefined; cancel: () => void }
)

/** How long the dialog is there before a click counts as an answer to it. */
const SETTLE_MS = 500

/**
 * What cannot be seen in a text but can change what it does: control and format
 * characters, such as those that turn the direction of a line, line breaks that
 * do not show as one, and letters that are blank.
 */
const UNSEEN =
  /\r(?!\n)|(?![\n\r\t])\p{C}|\p{Zl}|\p{Zp}|\p{Variation_Selector}|[\u115f\u1160\u2800\u3164\uffa0]/gu

/** `text` with a mark for each character that would not be seen. */
export function withUnseen(text: string): string {
  return text.replace(UNSEEN, (char) => {
    const code = char.codePointAt(0) ?? 0
    return `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`
  })
}

/** Shows a template's script and asks whether it may run, or tells that it
 * runs (ADR-0042). */
export function ScriptDialog({ script, asks, cancel }: ScriptShown) {
  const name = script.slice(script.lastIndexOf("/") + 1)
  if (!asks)
    return (
      <AppDialog
        open
        onOpenChange={(open) => !open && cancel()}
        title={`Running ${name}`}
      >
        <output>The template waits for what its script gives.</output>
        <div className="flex justify-end">
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </AppDialog>
    )
  return <AskDialog script={script} name={name} {...asks} />
}

function AskDialog({
  script,
  name,
  text,
  program,
  answer,
}: {
  script: string
  name: string
} & NonNullable<ScriptShown["asks"]>) {
  const code = useRef<HTMLPreElement>(null)
  // A second click on what opened it must not answer it.
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [])
  const lines = text.trimEnd().split("\n").length
  return (
    <AppDialog
      open
      onOpenChange={(open) => !open && answer(false)}
      title={`Let ${name} run?`}
      className="max-w-2xl"
      initialFocus={code}
    >
      <p className="wrap-anywhere">
        {script} is a program in this vault. It can do anything you can on this
        device: read and change your files, and use the network. Let it run only
        if you know what it does.
      </p>
      <pre
        ref={code}
        // Read with the keyboard too.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        aria-label={`The text of ${name}`}
        className="bg-muted focus-visible:ring-ring/50 max-h-96 min-h-20 shrink overflow-y-auto rounded-md p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere outline-none select-text focus-visible:ring-3"
      >
        {withUnseen(text)}
      </pre>
      <p className="text-muted-foreground text-xs wrap-anywhere">
        {lines === 1 ? "1 line" : `${lines} lines`}, run by {program}. Rocky
        asks again when this text changes, but does not check other files that
        it loads.
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => answer(false)}>
          Cancel
        </Button>
        <Button disabled={!settled} onClick={() => answer(true)}>
          Allow and run
        </Button>
      </div>
    </AppDialog>
  )
}
