/** The message API Rocky puts on the frame's page (`window.rocky`). */
type RockyTheme = "light" | "dark"

type RockyContext =
  | { kind: "tool"; toolId: string }
  | { kind: "file"; path: string }
  /** Out of sight, to answer with sheets as tables (`serve-tables.ts`). */
  | { kind: "export" }

/** What the user chose to link to (`PickedLink` in the app's `frame-api.ts`). */
type RockyPickedLink = {
  /** As a link in a note names it: `Ideas`. */
  target: string
  /** From the folder of the page's file: `../Notes/Ideas.md`. */
  path: string
  heading?: string
  name: string
}

type RockyLinkState = "resolved" | "missing" | "ambiguous"

/** The colours links have in the app, `#rrggbb`. */
type RockyLinkColors = Partial<Record<RockyLinkState, string>>

type RockyColors = { theme: RockyTheme; linkColors: RockyLinkColors }

interface RockyApi {
  vault: {
    read(path: string): Promise<string>
    readBytes(path: string): Promise<Uint8Array>
    write(path: string, text: string): Promise<void>
    writeBytes(path: string, bytes: Uint8Array): Promise<void>
  }
  links: {
    /**
     * Has the user choose what to link to; null when they choose nothing. The
     * keys pressed from now on are the picker's, which opens once `ready` is
     * done, unless that gives false.
     */
    pick(ready?: Promise<unknown>): Promise<RockyPickedLink | null>
    /** What each link leads to; null for one that is not into the vault. */
    states(links: string[]): Promise<(RockyLinkState | null)[]>
    /** What a Markdown note says to embed `place` (after `#`) of the page's file. */
    embed(place: string): Promise<string>
  }
  on(
    event: "init",
    handler: (
      message: {
        context: RockyContext
        /** Where the user was in the page before this one (`view.ts`). */
        view?: string
      } & RockyColors,
    ) => void,
  ): void
  on(event: "theme", handler: (message: RockyColors) => void): void
  /** A link was followed to `place` (after its `#`) in the page's file. */
  on(event: "place", handler: (message: { place: string }) => void): void
  /** Files of the vault may have changed. */
  on(event: "vault", handler: () => void): void
}

interface Window {
  rocky: RockyApi
}
