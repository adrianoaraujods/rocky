import { type AskFrame, frameExports } from "./frame-exports.ts"
import type { FramePageFiles } from "./plugin-frame.tsx"

/** A picture as SVG, for a light page and for a dark one. */
export type FramePicture = { light: string; dark: string }

/** Draws a text, or says that there is nothing in it to draw. */
export type DrawPicture = AskFrame<string, FramePicture | "empty">

/** Draws texts as pictures in a plugin's page out of sight. */
export const framePictures = (
  pageFiles: () => Promise<FramePageFiles>,
): DrawPicture =>
  frameExports({
    pageFiles,
    topic: "picture",
    keyOf: (text) => text,
    tell: (text) => ({ text }),
    read({ light, dark, empty }) {
      if (empty === true) return "empty"
      return typeof light === "string" && typeof dark === "string"
        ? { light, dark }
        : undefined
    },
  })
