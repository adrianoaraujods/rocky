import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import { cn } from "@rocky/ui/lib/utils"
import { useRef, useState } from "react"

export type SignInProps = {
  /** Signs in with `password`; throws an error saying why it failed. */
  onSignIn: (password: string) => Promise<void>
  /** The session ended while the app was open: it stays behind this screen. */
  again?: boolean
}

/** The sign-in screen of a Rocky server: its one password. */
export function SignIn({ onSignIn, again = false }: SignInProps) {
  const [password, setPassword] = useState("")
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)

  async function submit() {
    setBusy(true)
    setProblem(undefined)
    try {
      await onSignIn(password)
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
      // Ready to type the password again over the wrong one.
      field.current?.focus()
      field.current?.select()
    }
  }

  return (
    <main
      className={cn(
        "bg-background flex min-h-svh items-center justify-center p-4",
        // Over the app's dialogs too.
        again && "fixed inset-0 z-60 overflow-auto",
      )}
      // The app behind it has shortcuts of its own.
      onKeyDown={again ? (event) => event.stopPropagation() : undefined}
    >
      <form
        aria-labelledby="sign-in-title"
        className="flex w-full max-w-xs flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <h1 id="sign-in-title" className="font-heading text-lg font-medium">
          {again ? "Sign in again" : "Sign in to Rocky"}
        </h1>
        {again && (
          <p className="text-muted-foreground text-sm">
            Your session ended. Your open tabs and edits are kept.
          </p>
        )}
        <label
          htmlFor="sign-in-password"
          className="flex flex-col gap-1 text-sm"
        >
          Password
          <Input
            ref={field}
            id="sign-in-password"
            type="password"
            name="password"
            autoComplete="current-password"
            required
            // The only thing on the screen to do.
            // oxlint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
            value={password}
            readOnly={busy}
            aria-invalid={problem !== undefined}
            aria-describedby={problem && "sign-in-problem"}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {problem && (
          <p
            id="sign-in-problem"
            role="alert"
            className="text-destructive text-sm"
          >
            {problem}
          </p>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </main>
  )
}
