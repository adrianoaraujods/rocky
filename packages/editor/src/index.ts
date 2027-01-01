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
export {
  dropLinks,
  type LinkDropHost,
  type LinkDropRequest,
  linkDrop,
  pasteUrl,
  pasteUrlLink,
  ROCKY_DRAG_PATH_TYPE,
  TAKES_LINKS,
} from "./drag-paste.ts"
export { hostDiagnosticsEffect } from "./diagnostics.ts"
export { typstTokens, withTypstTokens } from "./highlight.ts"
export { heldOpenEffect, holdOpen } from "./held-open.ts"
export { external } from "./external.ts"
export { guardHiddenHeader, type HiddenHeader } from "./hidden-header.ts"
export {
  documentText,
  fileText,
  lineEndings,
  resetLineEndings,
  toDocPosition,
  toFileOffset,
} from "./line-endings.ts"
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
export {
  hasUrlScheme,
  describeLinkState,
  markChips,
  type LinkChipState,
  type RockyLinks,
  rockyLinks,
} from "./links.ts"
export {
  type RockyCompletion,
  type RockyCompletionSource,
  rockyCompletions,
} from "./rocky-completion.ts"
export { propertiesHeaderEnd } from "./properties.ts"
export {
  misspelledAt,
  type ProseReader,
  type SpellChecker,
  spelling,
} from "./spelling.ts"
export { TYPST_EDITOR_LINE_HEIGHT, typstTheme } from "./theme.ts"
export {
  type PreviewMode,
  previewModeEffect,
  recompileEffect,
} from "./widgets.ts"
