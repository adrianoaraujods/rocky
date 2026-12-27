import type { KatexOptions } from "katex"

/**
 * How Rocky draws LaTeX, which may come from anyone's file: nothing that opens
 * or loads anything, and no formula that takes the page with it.
 */
export const LATEX_LIMITS = {
  trust: false,
  maxExpand: 1000,
  maxSize: 20,
} satisfies KatexOptions
