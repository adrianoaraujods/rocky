/** What follows the files of the vault as they are renamed and moved. */
import { renamedTabId } from "./layout.ts"
import type { ChangeOf } from "./text-merge.ts"

/** Files of the vault on the move, with what was done so far. */
export type VaultMove = {
  done: Promise<void>
  renames: { from: string; to: string }[]
  /** The notes that were written in, and what in them. */
  rewritten: Map<string, ChangeOf>
  /** Those of them that could not be read again. */
  unread: Set<string>
}

/**
 * A file on its way to a tab. It follows its file as the open tabs do, so that
 * the tab does not start from what the file was as it was asked for.
 */
export type Opening = {
  path: string
  /** The text of a Typst note, once known. */
  text?: string
}

/** The file at `path` holds `text` now: those of `openings` for it take it. */
export function updateOpenings(
  openings: ReadonlySet<Opening>,
  path: string,
  text: string,
) {
  for (const opening of openings) if (opening.path === path) opening.text = text
}

/** Has `openings` follow a move to where `now` says, with the `texts` it gave. */
export function moveOpenings(
  openings: ReadonlySet<Opening>,
  now: (path: string) => string,
  texts: ReadonlyMap<string, string>,
) {
  for (const opening of openings) {
    opening.path = now(opening.path)
    opening.text = texts.get(opening.path) ?? opening.text
  }
}

/** The id the tab `tabId` has once `move` is done. */
export function tabIdAfter({ renames }: VaultMove, tabId: string): string {
  return renames.reduce((id, { from, to }) => renamedTabId(id, from, to), tabId)
}
