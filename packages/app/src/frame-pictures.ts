import type { VaultPicture } from "@rocky/excalidraw-frame/picture-file"

import { type AskFrame, frameExports } from "./frame-exports.ts"
import { hashOf } from "./hash.ts"
import type { FramePageFiles } from "./plugin-frame.tsx"

/** A picture as SVG, for a light page and for a dark one. */
export type FramePicture = { light: string; dark: string }

/** A drawing's text, and the pictures of the vault to show in it. */
export type DrawingToShow = {
  text: string
  pictures?: readonly VaultPicture[]
}

/** Draws a drawing, or says that there is nothing in it to draw. */
export type DrawPicture = AskFrame<DrawingToShow, FramePicture | "empty">

/** Draws texts as pictures in a plugin's page out of sight. */
export const framePictures = (
  pageFiles: () => Promise<FramePageFiles>,
): DrawPicture =>
  frameExports({
    pageFiles,
    topic: "picture",
    keyOf: ({ text, pictures = [] }) =>
      [
        hashOf(text),
        ...pictures.flatMap(({ file, dataURL }) => [file, hashOf(dataURL)]),
      ].join("\0"),
    tell: ({ text, pictures }) => ({ text, pictures }),
    read({ light, dark, empty }) {
      if (empty === true) return "empty"
      return typeof light === "string" && typeof dark === "string"
        ? { light, dark }
        : undefined
    },
  })
