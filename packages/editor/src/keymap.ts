import {
  acceptCompletion,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  copyLineDown,
  copyLineUp,
  indentLess,
  insertBlankLine,
  moveLineDown,
  moveLineUp,
  redo,
  redoSelection,
  simplifySelection,
  standardKeymap,
  toggleBlockComment,
  toggleLineComment,
  undo,
  undoSelection,
} from "@codemirror/commands";
import { nextDiagnostic } from "@codemirror/lint";
import { gotoLine, selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import { EditorSelection, Facet } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";

import {
  cursorAddVertical,
  insertTabLike,
  toggleEmph,
  toggleStrong,
  toggleUnderline,
} from "./commands";
import { replacedFrames } from "./widgets";

/**
 * Whether the editor is running vim bindings. Vim handles keys from a DOM
 * listener that CodeMirror's keymap runs before, so Escape has to be left
 * unhandled or it never reaches the vim plugin. Set through the same
 * compartment as the vim extension.
 */
export const vimKeymapFacet = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

/**
 * The app's shortcuts dialog mirrors the common entries here. When a chord
 * changes, update `EDITOR_SHORTCUTS` in `apps/web/src/lib/keybindings.ts` too.
 */
export const typstKeymap = keymap.of([
  ...completionKeymap.filter((binding) => binding.key !== "Escape"),
  ...closeBracketsKeymap,
  {
    key: "Tab",
    run: acceptCompletion,
  },
  {
    key: "Mod-z",
    run: undo,
    preventDefault: true,
  },
  {
    key: "Mod-y",
    mac: "Mod-Shift-z",
    run: redo,
    preventDefault: true,
  },
  {
    key: "Mod-Shift-z",
    run: redo,
    preventDefault: true,
  },
  {
    key: "Mod-u",
    run: undoSelection,
    preventDefault: true,
  },
  {
    key: "Alt-u",
    mac: "Mod-Shift-u",
    run: redoSelection,
    preventDefault: true,
  },
  {
    key: "Mod-/",
    run: toggleLineComment,
  },
  {
    mac: "Cmd-Alt-/",
    win: "Shift-Alt-a",
    linux: "Ctrl+Shift+a",
    run: toggleBlockComment,
  },
  {
    key: "Mod-#",
    run: toggleLineComment,
  },
  {
    key: "Mod-Shift-7",
    run: toggleLineComment,
  },
  {
    key: "Mod-Shift-/",
    run: toggleLineComment,
  },
  {
    key: "Shift-Alt-a",
    run: toggleBlockComment,
  },
  {
    key: "Mod-b",
    run: toggleStrong,
  },
  {
    key: "Mod-Shift-f",
    run: toggleStrong,
  },
  {
    key: "Mod-i",
    run: toggleEmph,
  },
  {
    key: "Mod-Shift-K",
    run: toggleEmph,
  },
  {
    key: "Mod-u",
    run: toggleUnderline,
  },
  {
    key: "Alt-ArrowUp",
    run: moveLineUp,
  },
  {
    key: "Shift-Alt-ArrowUp",
    run: copyLineUp,
  },
  {
    key: "Alt-ArrowDown",
    run: moveLineDown,
  },
  {
    key: "Shift-Alt-ArrowDown",
    run: copyLineDown,
  },
  {
    key: "Tab",
    run: insertTabLike,
    shift: indentLess,
  },
  {
    key: "Mod-Enter",
    run: insertBlankLine,
  },
  {
    key: "F8",
    run: nextDiagnostic,
  },
  {
    key: "Mod-g",
    run: gotoLine,
    scope: "editor goto-panel search-panel",
  },
  {
    key: "Escape",
    run: (view) => {
      if (view.state.facet(vimKeymapFacet)) {
        // Dismiss a completion but leave Escape for vim to exit insert mode.
        closeCompletion(view);

        return false;
      }

      return closeCompletion(view) || simplifySelection(view);
    },
  },
  {
    key: "Mod-Alt-ArrowUp",
    run: (n) => cursorAddVertical(n, -1),
  },
  {
    key: "Mod-Alt-ArrowDown",
    run: (n) => cursorAddVertical(n, 1),
  },
  {
    key: "Mod-Shift-l",
    run: selectSelectionMatches,
  },
  {
    key: "Mod-d",
    run: selectNextOccurrence,
    preventDefault: true,
  },
  {
    key: "ArrowUp",
    run: (view) => enterRenderedBlock(view, -1),
  },
  {
    key: "ArrowDown",
    run: (view) => enterRenderedBlock(view, 1),
  },
  {
    key: "Shift-ArrowUp",
    run: (view) => extendRenderedBlock(view, -1),
  },
  {
    key: "Shift-ArrowDown",
    run: (view) => extendRenderedBlock(view, 1),
  },
  ...standardKeymap.filter((binding) => binding.key !== "Escape"),
]);

/**
 * Vertical cursor motion stops at a block replacement because the hidden
 * source has no cursor position inside it. Move into the adjacent rendered
 * line, then resolve the visual goal column against the source text once that
 * block's source reaches the DOM.
 */
function enterRenderedBlock(view: EditorView, direction: -1 | 1): boolean {
  const state = view.state;
  const selection = state.selection.main;
  if (!selection.empty) return false;

  const frames = replacedFrames(state).filter((frame) => frame.block);
  if (!frames.length) return false;

  const doc = state.doc;
  const line = doc.lineAt(selection.head);
  const frame = frames.find((entry) => {
    const start = doc.lineAt(entry.from).number;
    const end = doc.lineAt(entry.to).number;
    return direction < 0 ? end === line.number - 1 && start <= end : start === line.number + 1;
  });
  if (!frame) return false;

  const target = direction < 0 ? doc.lineAt(frame.to) : doc.lineAt(frame.from);
  const content = view.contentDOM.getBoundingClientRect();
  const coords = view.coordsAtPos(selection.head);
  const goal = selection.goalColumn ?? (coords === null ? undefined : coords.left - content.left);

  if (goal === undefined) {
    const column = selection.head - line.from;
    view.dispatch({
      selection: { anchor: Math.min(target.from + column, target.to) },
    });

    return true;
  }

  // Activate the block first.
  view.dispatch({ selection: { anchor: target.from } });
  queueMicrotask(() => {
    if (!view.hasFocus || view.state.selection.main.head !== target.from) return;

    const lineCoords = view.coordsAtPos(target.from);
    if (!lineCoords) return;

    const refined = view.posAtCoords({
      x: content.left + goal,
      y: (lineCoords.top + lineCoords.bottom) / 2,
    });
    if (refined === null) return;

    const position = Math.max(target.from, Math.min(target.to, refined));
    if (position === target.from) return;

    view.dispatch({
      selection: EditorSelection.cursor(position, undefined, undefined, goal),
      scrollIntoView: true,
    });
  });

  return true;
}

function extendRenderedBlock(view: EditorView, direction: -1 | 1): boolean {
  const state = view.state;
  const selection = state.selection.main;
  const moved = view.moveVertically(selection, direction > 0);

  if (moved.head === selection.head) return false;

  const frames = replacedFrames(state).filter((frame) => frame.block);
  let target: number | undefined;

  if (direction > 0) {
    target = frames.find((frame) => frame.from > selection.head && frame.from <= moved.head)?.to;
  } else {
    for (let index = frames.length - 1; index >= 0; index--) {
      const frame = frames[index]!;

      if (frame.to < selection.head && frame.to >= moved.head) {
        target = frame.from;
        break;
      }
    }
  }

  if (target === undefined || target === selection.head) return false;

  const content = view.contentDOM.getBoundingClientRect();
  const coords = view.coordsAtPos(selection.head);
  const goal = selection.goalColumn ?? (coords === null ? undefined : coords.left - content.left);

  view.dispatch({
    selection: EditorSelection.range(selection.anchor, target, goal),
    scrollIntoView: true,
    userEvent: "select",
  });

  return true;
}
