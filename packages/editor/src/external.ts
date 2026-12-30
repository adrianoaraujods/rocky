import { Annotation } from "@codemirror/state"

/** Marks a change the editor takes from the file, rather than an edit to save. */
export const external = Annotation.define<boolean>()
