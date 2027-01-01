import type { Property } from "@rocky/client"

/** Puts the property `key` right before `before`, or last without one. */
export type PropertyMove = { key: string; before: string | undefined }

/**
 * `properties` with `moves` made, one after another. A move of what is no
 * longer there, or before it, is none.
 */
export function withMoves(
  properties: readonly Property[],
  moves: readonly PropertyMove[],
): Property[] {
  let made = [...properties]
  for (const { key, before } of moves) {
    const moved = made.find((property) => property.key === key)
    if (!moved || key === before) continue
    const others = made.filter((property) => property !== moved)
    const to =
      before === undefined
        ? others.length
        : others.findIndex((property) => property.key === before)
    if (to >= 0) made = others.toSpliced(to, 0, moved)
  }
  return made
}
