/** Stands in for `@rocky/spreadsheet-frame` in tests, which have no built page. */
export async function spreadsheetPageFiles(): Promise<Record<string, string>> {
  return { "index.html": "<html><body>spreadsheet page</body></html>" }
}
