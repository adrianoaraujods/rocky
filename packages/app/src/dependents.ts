// Added by Rocky (not from Typbase).
//
// Picking the open notes to re-render after a save (issue #68, ADR-0024):
// editing a note re-renders the notes that use it when they are open.

/**
 * The dependents of a note that are open, in `dependents`' order and
 * deduped. `openPaths` is the set of open notes' vault paths.
 */
export function openDependents(
  dependents: string[],
  openPaths: Iterable<string>,
): string[] {
  const open = new Set(openPaths)
  const seen = new Set<string>()
  const result: string[] = []
  for (const dependent of dependents) {
    if (!open.has(dependent) || seen.has(dependent)) continue
    seen.add(dependent)
    result.push(dependent)
  }
  return result
}
