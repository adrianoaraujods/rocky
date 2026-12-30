/**
 * The spreadsheet plugin's page, as the files a frame loads (ADR-0029): the
 * built script and stylesheet (`pnpm build` in this package) and the page
 * that names them. The app loads them on demand, when a spreadsheet is
 * opened, because the script is large, and sends the page its script.
 */

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Spreadsheet</title>
    <link rel="stylesheet" href="frame.css" />
  </head>
  <body>
    <div id="root"></div>
    <script src="frame.js"></script>
  </body>
</html>
`

export type {
  SheetName,
  SheetTable,
  TableAnswer,
  TableCell,
  TextLook,
} from "./table-message.ts"

/** The plugin's files by path inside its folder, as `PluginFrame` reads them. */
export async function spreadsheetPageFiles(): Promise<Record<string, string>> {
  const [script, style] = await Promise.all([
    import("../dist/frame.js?raw"),
    import("../dist/frame.css?raw"),
  ])
  return {
    "index.html": PAGE,
    "frame.js": script.default,
    "frame.css": style.default,
  }
}
