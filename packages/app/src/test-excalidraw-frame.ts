/** Stands in for `@rocky/excalidraw-frame` in tests, which have no built page. */
export async function excalidrawPageFiles(): Promise<Record<string, string>> {
  return { "index.html": "<html><body>drawing page</body></html>" }
}
