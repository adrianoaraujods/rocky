import type { ScriptQuestion } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"
import { Input } from "@rocky/ui/components/input"
import { NativeSelect } from "@rocky/ui/components/native-select"
import { type RefObject, useEffect, useId, useRef, useState } from "react"

/** What the dialog of a template's script is open for: to ask whether it may
 * run, to wait for it, or for the user to answer it. */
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
  | { asks?: undefined; cancel: () => void; question?: QuestionShown }
)

/** What the script asks the user. */
type QuestionShown = ScriptQuestion & {
  /** Another one for each question. */
  id: number
  answer: (text: string) => void
}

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

/** Shows a template's script and asks whether it may run, tells that it runs,
 * or asks what the script wants to know (ADR-0042). */
export function ScriptDialog(shown: ScriptShown) {
  const { script, asks, cancel } = shown
  const name = script.slice(script.lastIndexOf("/") + 1)
  if (!asks && shown.question)
    return (
      <QuestionDialog
        key={shown.question.id}
        name={name}
        cancel={shown.cancel}
        {...shown.question}
      />
    )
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

function QuestionDialog({
  name,
  question,
  default: first,
  options,
  answer,
  cancel,
}: QuestionShown & { name: string; cancel: () => void }) {
  const id = useId()
  const field = useRef<HTMLInputElement | HTMLSelectElement>(null)
  const [text, setText] = useState(first ?? options?.[0] ?? "")
  return (
    <AppDialog
      open
      onOpenChange={(open) => !open && cancel()}
      title={`${name} asks`}
      initialFocus={field}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          answer(text)
        }}
      >
        <label
          htmlFor={id}
          className="max-h-60 overflow-y-auto whitespace-pre-wrap wrap-anywhere"
        >
          {question}
        </label>
        {options ? (
          <NativeSelect
            ref={field as RefObject<HTMLSelectElement>}
            id={id}
            value={text}
            onChange={({ target }) => setText(target.value)}
          >
            {[...new Set(options)].map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <Input
            ref={field as RefObject<HTMLInputElement>}
            id={id}
            value={text}
            autoComplete="off"
            onFocus={({ target }) => target.select()}
            onChange={({ target }) => setText(target.value)}
          />
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit">Answer</Button>
        </div>
      </form>
    </AppDialog>
  )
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
