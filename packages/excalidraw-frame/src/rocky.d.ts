/** The message API Rocky puts on the frame's page (`window.rocky`). */
type RockyTheme = "light" | "dark"

type RockyContext =
  | { kind: "tool"; toolId: string }
  | { kind: "file"; path: string; readOnly?: boolean }
  | { kind: "export" }

interface RockyApi {
  vault: {
    read(path: string): Promise<string>
    write(path: string, text: string): Promise<void>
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
