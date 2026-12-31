import { type Color, COLORS, type Format } from "./marks.ts"
import type { Paragraph } from "./paragraphs.ts"
import type { Block } from "./inserts.ts"

// The items of the writing menu, each a command by the id a manifest uses.

type Item = {
  label: string
  /** What Typst has nothing for. */
  markdownOnly?: true
} & (
  | { kind: "format"; format: Format; color?: Color }
  | { kind: "paragraph"; paragraph: Paragraph }
  | { kind: "block"; block: Block }
  | { kind: "text"; reads?: true }
)

const FORMATS = {
  "format-bold": { kind: "format", label: "Bold", format: "bold" },
  "format-italic": { kind: "format", label: "Italic", format: "italic" },
  "format-strikethrough": {
    kind: "format",
    label: "Strikethrough",
    format: "strikethrough",
  },
  "format-highlight": {
    kind: "format",
    label: "Default",
    format: "highlight",
  },
  "format-code": { kind: "format", label: "Code", format: "code" },
  "format-math": { kind: "format", label: "Math", format: "math" },
  "format-comment": { kind: "format", label: "Comment", format: "comment" },
} as const satisfies Record<string, Item>

const HIGHLIGHTS = Object.fromEntries(
  COLORS.map((color) => [
    `highlight-${color}`,
    {
      kind: "format",
      label: `${color[0]?.toUpperCase()}${color.slice(1)}`,
      format: "highlight",
      color,
    },
  ]),
) as Record<`highlight-${Color}`, Item>

const heading = (level: 1 | 2 | 3 | 4 | 5 | 6) =>
  ({
    kind: "paragraph",
    label: `Heading ${level}`,
    paragraph: `heading-${level}`,
  }) as const

const PARAGRAPHS = {
  "paragraph-bullet-list": {
    kind: "paragraph",
    label: "Bullet list",
    paragraph: "bullet-list",
  },
  "paragraph-numbered-list": {
    kind: "paragraph",
    label: "Numbered list",
    paragraph: "numbered-list",
  },
  "paragraph-task-list": {
    kind: "paragraph",
    label: "Task list",
    paragraph: "task-list",
    markdownOnly: true,
  },
  "paragraph-heading-1": heading(1),
  "paragraph-heading-2": heading(2),
  "paragraph-heading-3": heading(3),
  "paragraph-heading-4": heading(4),
  "paragraph-heading-5": heading(5),
  "paragraph-heading-6": heading(6),
  "paragraph-body": { kind: "paragraph", label: "Body", paragraph: "body" },
  "paragraph-quote": { kind: "paragraph", label: "Quote", paragraph: "quote" },
} as const satisfies Record<string, Item>

const ITEMS = {
  "add-link": { kind: "text", label: "Add link" },
  "add-external-link": {
    kind: "text",
    label: "Add external link",
    markdownOnly: true,
  },
  ...FORMATS,
  ...HIGHLIGHTS,
  "clear-formatting": { kind: "text", label: "Clear formatting" },
  ...PARAGRAPHS,
  "insert-footnote": { kind: "text", label: "Footnote" },
  "insert-table": { kind: "block", label: "Table", block: "table" },
  "insert-callout": {
    kind: "block",
    label: "Callout",
    block: "callout",
    markdownOnly: true,
  },
  "insert-horizontal-line": {
    kind: "block",
    label: "Horizontal line",
    block: "horizontal-line",
  },
  "insert-code-block": {
    kind: "block",
    label: "Code block",
    block: "code-block",
  },
  "insert-math-block": {
    kind: "block",
    label: "Math block",
    block: "math-block",
  },
  "embed-file": { kind: "text", label: "Embed other file…" },
  "select-all": { kind: "text", label: "Select all", reads: true },
  cut: { kind: "text", label: "Cut" },
  copy: { kind: "text", label: "Copy", reads: true },
  paste: { kind: "text", label: "Paste" },
  "paste-plain-text": { kind: "text", label: "Paste as plain text" },
} as const satisfies Record<string, Item>

export type WritingCommand = keyof typeof ITEMS

export const isWritingCommand = (id: string): id is WritingCommand =>
  Object.hasOwn(ITEMS, id)

export const itemOf = (id: WritingCommand): Item => ITEMS[id]

/** The menu's submenus: their sections, in order. */
export const FORMAT_ITEMS = {
  before: ["format-bold", "format-italic", "format-strikethrough"],
  highlight: [
    "format-highlight",
    ...COLORS.map((color) => `highlight-${color}` as const),
  ],
  after: ["format-code", "format-math", "format-comment"],
} as const satisfies Record<string, readonly WritingCommand[]>

export const PARAGRAPH_ITEMS = [
  ["paragraph-bullet-list", "paragraph-numbered-list", "paragraph-task-list"],
  [
    "paragraph-heading-1",
    "paragraph-heading-2",
    "paragraph-heading-3",
    "paragraph-heading-4",
    "paragraph-heading-5",
    "paragraph-heading-6",
    "paragraph-body",
  ],
  ["paragraph-quote"],
] as const satisfies readonly (readonly WritingCommand[])[]

export const INSERT_ITEMS = [
  "insert-footnote",
  "insert-table",
  "insert-callout",
  "insert-horizontal-line",
  "insert-code-block",
  "insert-math-block",
] as const satisfies readonly WritingCommand[]
