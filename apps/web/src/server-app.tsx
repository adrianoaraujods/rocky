import { App, SignIn, type VaultFileReader } from "@rocky/app"
import type { VaultRef } from "@rocky/client"
import { createHttpClient, isSignedIn, signIn } from "@rocky/client/http"
import type { Engine, PdfExporter } from "@rocky/engine"
import type { Spelling } from "@rocky/spelling"
import { useCallback, useEffect, useState } from "react"

type Session = "checking" | "signed-out" | "signed-in"

/**
 * The web app served by a Rocky server (`apps/server`): sign in, then the
 * app, which starts in the server's vault, over the HTTP transport (ADR-0019).
 * The sign-in screen comes back, over the app, when the session ends.
 */
export function ServerApp({
  engine,
  makePdf,
  spelling,
  vaultFiles,
}: {
  engine: Engine
  makePdf: PdfExporter
  spelling: Spelling
  vaultFiles: VaultFileReader
}) {
  const [session, setSession] = useState<Session>("checking")
  const [client] = useState(() =>
    createHttpClient({ onSignedOut: () => setSession("signed-out") }),
  )

  // Whether the app was shown: from then on it stays.
  const [opened, setOpened] = useState(false)
  const enter = useCallback(() => {
    setSession("signed-in")
    setOpened(true)
  }, [])

  useEffect(() => {
    let current = true
    isSignedIn().then(
      (signedIn) => {
        if (!current) return
        if (signedIn) enter()
        else setSession("signed-out")
      },
      () => {
        if (current) setSession("signed-out")
      },
    )
    return () => {
      current = false
    }
  }, [enter])

  /** The server's one vault. */
  async function serverVault(): Promise<VaultRef | undefined> {
    return (await client.recentVaults())[0]
  }

  if (session === "checking") return null
  const signedOut = session === "signed-out"
  return (
    <>
      {opened && (
        // Kept while signed out: its tabs may have edits not saved yet.
        <div inert={signedOut} className="contents">
          <App
            engine={engine}
            makePdf={makePdf}
            spelling={spelling}
            client={client}
            pickVault={serverVault}
            pickVaultLabel="Open server vault"
            vaultFiles={vaultFiles}
          />
        </div>
      )}
      {signedOut && (
        <SignIn
          again={opened}
          onSignIn={async (password) => {
            await signIn(password)
            enter()
            client.reconnect()
          }}
        />
      )}
    </>
  )
}
