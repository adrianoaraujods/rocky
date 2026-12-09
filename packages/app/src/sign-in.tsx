import { Button } from "@rocky/ui/components/button";
import { useState } from "react";

export type SignInProps = {
  /** Signs in with `password`; throws an error saying why it failed. */
  onSignIn: (password: string) => Promise<void>;
};

/** The sign-in screen of a Rocky server: its one password. */
export function SignIn({ onSignIn }: SignInProps) {
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setProblem(undefined);
    try {
      await onSignIn(password);
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <form
        aria-labelledby="sign-in-title"
        className="flex w-full max-w-xs flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h1 id="sign-in-title" className="font-heading text-lg font-medium">
          Sign in to Rocky
        </h1>
        <label className="flex flex-col gap-1 text-sm">
          Password
          <input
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
            onChange={(event) => setPassword(event.target.value)}
            className="border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive w-full rounded-md border bg-transparent px-2 py-1 outline-none focus-visible:ring-3"
          />
        </label>
        {problem && (
          <p role="alert" className="text-destructive text-sm">
            {problem}
          </p>
        )}
        <Button type="submit" disabled={busy}>
          Sign in
        </Button>
      </form>
    </main>
  );
}
