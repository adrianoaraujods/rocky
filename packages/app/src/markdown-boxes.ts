import {
  type EditorState,
  type Extension,
  Facet,
  MapMode,
  type Range,
  StateField,
} from "@codemirror/state"
import { BlockWrapper, EditorView } from "@codemirror/view"
import { type Construct, constructsField } from "codemirror-obsidian-md/editor"

// Blocks of several lines drawn as one box: a callout, a quote, a code block.
// Each is one element around its lines, so a box in a box is one too.

export type Box = {
  tagName: string
  attributes: Record<string, string>
}

type PlacedBox = { from: number; to: number; wrapper: BlockWrapper }

/** Says which box, if any, a construct's lines are in. */
export const boxProviders =
  Facet.define<(construct: Construct, state: EditorState) => Box | null>()

function place(state: EditorState): PlacedBox[] {
  const providers = state.facet(boxProviders)
  const boxes: PlacedBox[] = []
  // The ends of the boxes around the construct: they come from the outside in.
  const open: number[] = []
  for (const construct of state.field(constructsField)) {
    if (construct.to < construct.from) continue
    for (const provider of providers) {
      const box = provider(construct, state)
      if (!box) continue
      while (open.length > 0 && (open.at(-1) ?? 0) < construct.from) open.pop()
      const rank = Math.max(0, 50 - open.length)
      open.push(construct.to)
      boxes.push({
        from: state.doc.lineAt(construct.from).from,
        to: construct.to,
        wrapper: BlockWrapper.create({ ...box, rank }),
      })
    }
  }
  return boxes
}

const boxesField = StateField.define<PlacedBox[]>({
  create: place,
  update(boxes, { changes, docChanged, startState, state }) {
    if (docChanged)
      // What is typed at the end of a box is in it until the next parse.
      return boxes.flatMap((box) => {
        const from = changes.mapPos(box.from, -1, MapMode.TrackDel)
        const to = changes.mapPos(box.to, 1, MapMode.TrackDel)
        return from === null || to === null || to <= from
          ? []
          : [{ ...box, from, to }]
      })
    return state.field(constructsField) === startState.field(constructsField)
      ? boxes
      : place(state)
  },
  provide: (field) =>
    EditorView.blockWrappers.from(field, (boxes) =>
      BlockWrapper.set(
        boxes.map(
          ({ from, to, wrapper }): Range<BlockWrapper> =>
            wrapper.range(from, to),
        ),
        true,
      ),
    ),
})

export const markdownBoxes: Extension = boxesField
