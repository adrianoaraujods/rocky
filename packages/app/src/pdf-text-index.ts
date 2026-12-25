/**
 * Opt-in PDF text for search (issue #94): reads the vault's PDFs that have no
 * indexed text yet (or changed since) through pdf.js and hands each one's
 * pages to the vault index, which keeps them and searches them with the notes.
 * The PDF plugin runs this only while its `pdf.indexText` setting is on.
 */
import type { Client } from "@rocky/client"

import type { PdfLoader } from "./pdf-document.ts"

/** The document type id of PDFs, as the vault index tags them. */
export const PDF_DOCUMENT_TYPE = "pdf"

type IndexClient = Pick<
  Client,
  "pendingText" | "contentHash" | "setText" | "readFile"
>

/**
 * Extracts the text of every PDF the index still waits for, one at a time
 * (each document is parsed in its own pdf.js Worker and destroyed when done).
 * A PDF that cannot be read, such as a password-protected one, is recorded
 * with no text so it is not tried again until the file changes. `cancelled`
 * is checked between files, so turning the setting off stops the work.
 */
export async function indexPdfText({
  client,
  load,
  cancelled = () => false,
}: {
  client: IndexClient
  load: PdfLoader
  cancelled?: () => boolean
}): Promise<void> {
  for (const path of await client.pendingText(PDF_DOCUMENT_TYPE)) {
    if (cancelled()) return
    // Asked before the file is read: if it changes from here on, the text is
    // not kept as that of its new content, and the change starts another run.
    const hash = await client.contentHash(path)
    const bytes = await client.readFile(path)
    if (hash === null || !bytes || cancelled()) continue
    const pages = await extractPages(bytes, load)
    if (cancelled()) return
    await client.setText(path, pages, hash)
  }
}

async function extractPages(
  bytes: Uint8Array,
  load: PdfLoader,
): Promise<string[]> {
  let document
  try {
    document = await load(bytes)
  } catch {
    return []
  }
  try {
    const pages: string[] = []
    for (let number = 1; number <= document.pageCount; number++) {
      pages.push(await (await document.getPage(number)).getText())
    }
    return pages
  } catch {
    return []
  } finally {
    await document.destroy().catch(() => {})
  }
}
