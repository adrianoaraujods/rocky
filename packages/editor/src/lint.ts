import type { Diagnostic } from "@codemirror/lint";
import type { EditorState } from "@codemirror/state";

import { forEachDiagnostic } from "@codemirror/lint";
import { RangeSet, StateField } from "@codemirror/state";
import { gutter, GutterMarker, type EditorView } from "@codemirror/view";

/**
 * Lint gutter markers keyed by line start.
 */
const lintMarkers = StateField.define<RangeSet<GutterMarker>>({
  create: markersFor,
  update: (_markers, transaction) => markersFor(transaction.state),
});

function markersFor(state: EditorState): RangeSet<GutterMarker> {
  const byLine = new Map<number, Diagnostic[]>();

  forEachDiagnostic(state, (diagnostic, from) => {
    const line = state.doc.lineAt(from);
    const list = byLine.get(line.from);
    if (list) list.push(diagnostic);
    else byLine.set(line.from, [diagnostic]);
  });

  return RangeSet.of(
    [...byLine].map(([from, diagnostics]) => new TypstLintMarker(diagnostics).range(from)),
    true,
  );
}

class TypstLintMarker extends GutterMarker {
  public constructor(private readonly diagnostics: Diagnostic[]) {
    super();
  }

  public override toDOM(): HTMLElement {
    const element = document.createElement("div");
    element.className = `cm-lint-marker cm-lint-marker-${maxSeverity(this.diagnostics)}`;
    const message = this.diagnostics.map((diagnostic) => diagnostic.message).join("\n");
    element.setAttribute("aria-label", message);
    element.dataset.lintMessage = message;
    element.title = message;

    return element;
  }
}

function maxSeverity(diagnostics: readonly Diagnostic[]): string {
  let severity = "hint";
  let weight = 1;

  for (const diagnostic of diagnostics) {
    const current =
      diagnostic.severity === "error"
        ? 4
        : diagnostic.severity === "warning"
          ? 3
          : diagnostic.severity === "info"
            ? 2
            : 1;
    if (current > weight) {
      severity = diagnostic.severity;
      weight = current;
    }
  }

  return severity;
}

function widgetMarker(
  view: EditorView,
  _widget: unknown,
  block: { from: number; to: number },
): GutterMarker | null {
  const diagnostics: Diagnostic[] = [];

  forEachDiagnostic(view.state, (diagnostic, from) => {
    if (from >= block.from && from <= block.to) diagnostics.push(diagnostic);
  });

  return diagnostics.length ? new TypstLintMarker(diagnostics) : null;
}

export const typstLintGutter = [
  lintMarkers,
  gutter({
    class: "cm-gutter-lint typst-lint-gutter",
    markers: (view) => view.state.field(lintMarkers),
    widgetMarker,
  }),
];
