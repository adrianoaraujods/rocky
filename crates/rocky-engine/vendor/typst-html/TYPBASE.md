# Vendored typst-html

Base: typst-html 0.15.1 from crates.io.

Local changes:

- Adds `HtmlStyleMode::Visual` and `VisualHtmlDocument`. Visual documents keep
  Typst text and container styling in inline CSS: text fill/size/font/weight/
  style/tracking/spacing, block and box fill/stroke/inset/radius/width/height,
  highlight backgrounds, and math size/font/color.
- Reads the visual base style from the first paragraph or text run, so body
  text does not get a wrapper span per run.
- Backports the MathML matrix spacing selector fix from upstream db9b1de.
- Keeps semantic HTML output unchanged for publishing, plugins, and chat.
- Emits Typst lengths in CSS pixels at 1pt = 1px, the app's layout convention.

The crate is patched through the workspace `[patch.crates-io]` entry. Its
normalized manifest depends on crates.io versions, so the patch does not
duplicate `typst-library`.
