import { App, SignIn, type VaultFileReader } from "@rocky/app"
import type { VaultRef } from "@rocky/client"
import { createHttpClient, isSignedIn, signIn } from "@rocky/client/http"
import type { Engine } from "@rocky/engine"
import { useEffect, useState } from "react"

type Session = "checking" | "signed-out" | "signed-in"

/**
 * The web app served by a Rocky server (`apps/server`): sign in, then the
 * app on the server's vault over the HTTP transport (ADR-0019). The sign-in
 * screen comes back when the session ends.
 */
export function ServerApp({
  engine,
  vaultFiles,
}: {
  engine: Engine
  vaultFiles: VaultFileReader
}) {
  const [session, setSession] = useState<Session>("checking")
  const [client] = useState(() =>
    createHttpClient({ onSignedOut: () => setSession("signed-out") }),
  )

  useEffect(() => {
    isSignedIn().then(
      (signedIn) => setSession(signedIn ? "signed-in" : "signed-out"),
      () => setSession("signed-out"),
    )
  }, [])

  /** The server's one vault. */
  async function serverVault(): Promise<VaultRef | undefined> {
    return (await client.recentVaults())[0]
  }

  switch (session) {
    case "checking":
      return null
    case "signed-out":
      return (
        <SignIn
          onSignIn={async (password) => {
            await signIn(password)
            setSession("signed-in")
          }}
        />
      )
    case "signed-in":
      return (
        <App
          engine={engine}
          client={client}
          pickVault={serverVault}
          pickVaultLabel="Open server vault"
          vaultFiles={vaultFiles}
        />
      )
  }
}
