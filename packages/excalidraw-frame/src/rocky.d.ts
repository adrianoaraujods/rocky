/** The message API Rocky puts on the frame's page (`window.rocky`). */
type RockyTheme = "light" | "dark"

type RockyContext =
  | { kind: "tool"; toolId: string }
  | { kind: "file"; path: string; readOnly?: boolean }
  | { kind: "export" }

/** What the user chose to link to (`PickedLink` in the app's `frame-api.ts`). */
type RockyPicked =
  | {
      /** As a link in a note names it: `Ideas`. */
      target: string
      /** From the folder of the page's file: `../Notes/Ideas.md`. */
      path: string
      heading?: string
      name: string
    }
  /** A web address that the user typed, when the page takes them. */
  | { address: string }

interface RockyApi {
  vault: {
    read(path: string): Promise<string>
    write(path: string, text: string): Promise<void>
  }
  links: {
    /**
     * Has the user choose what to link to; null when they choose nothing. The
     * keys pressed from now on are the picker's.
     */
    pick(
      ready: undefined,
      options: { addresses: true },
    ): Promise<RockyPicked | null>
  }
  on(
    event: "init",
    handler: (message: { context: RockyContext; theme: RockyTheme }) => void,
  ): void
  on(event: "theme", handler: (message: { theme: RockyTheme }) => void): void
}

interface Window {
  rocky: RockyApi
}
