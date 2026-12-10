// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

/**
 * `@rocky/editor`: CodeMirror 6 live preview for Typst notes. A fork of
 * Typbase's `@typbase/codemirror` (ADR-0017) driven by `@rocky/engine`.
 */
export {
  type LivePreviewOptions,
  livePreview,
  typstEditingExtensions,
  typstLanguageHelp,
} from "./plugin.ts"
export { hostDiagnosticsEffect } from "./diagnostics.ts"
export {
  type LinkPickerHost,
  type LinkPickerController,
  type LinkPickerRequest,
  doubleBracket,
  doubleBracketFacet,
  linkPicker,
  linkPickerController,
  openLinkPicker,
} from "./link-picker.ts"
export { type LinkChipState, type RockyLinks, rockyLinks } from "./links.ts"
export {
  type RockyCompletion,
  type RockyCompletionSource,
  rockyCompletions,
} from "./rocky-completion.ts"
export { TYPST_EDITOR_LINE_HEIGHT, typstTheme } from "./theme.ts"
export {
  type PreviewMode,
  previewModeEffect,
  recompileEffect,
} from "./widgets.ts"
