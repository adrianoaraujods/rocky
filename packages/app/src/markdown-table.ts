import "./markdown-table.css"

import {
  isolateHistory,
  redo,
  selectAll,
  standardKeymap,
  undo,
} from "@codemirror/commands"
import { syntaxTree } from "@codemirror/language"
import {
  Annotation,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  Prec,
  type Range,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view"
import { type Construct, constructsField } from "codemirror-obsidian-md/editor"

import { frontmatterLength } from "./frontmatter.ts"
import { readHighlight } from "./markdown-highlights.ts"
import { formattingOf } from "./markdown-html.ts"
import {
  type Align,
  cellAt,
  cellSource,
  decodeCell,
  deleteColumn,
  deleteRow,
  emptyTable,
  encodeCell,
  insertColumn,
  insertRow,
  lineCells,
  moveColumn,
  moveRow,
  readTable,
  setAlign,
  setCell,
  type TableEdit,
  type TableModel,
} from "./markdown-table-model.ts"
import { isMac } from "./shortcut-keys.ts"
import { smallestChange } from "./text-change.ts"
import { type MenuAnchor, menuPlace } from "./writing/note-input.ts"

// Tables in a Markdown note's live preview (ADR-0034). A table is one widget
// over its source lines. The cell being written holds a small editor of its
// own, whose edits go to the note's editor at once: the note's text, saving
// and undo know nothing of the widget.

type TableRow = Extract<Construct["node"], { type: "tableRow" }>
type PhrasingContent = TableRow["children"][number]["children"][number]

/** One action of a table's menu. */
export type TableAction = {
  label: string
  shortcut?: string
  disabled?: boolean
  /** Whether it is the choice in effect; omitted for a plain action. */
  checked?: boolean
  run: () => void
}

/** A menu the table asks its host to open. */
export type TableMenuRequest = {
  label: string
  anchor: MenuAnchor
  /** Whether what the note's own menu has goes after its groups. */
  writing?: boolean
  groups: TableAction[][]
  /** The menu closed, by a choice or without one. */
  onClose: () => void
}

export type TableHost = {
  /** Draws a link, an embed or maths, as the text outside tables does. */
  renderInline(node: Construct["node"], view: EditorView): HTMLElement | null
  /** Lets go of what `renderInline` made inside `dom`. */
  release(dom: HTMLElement): void
  /** Parses one table's source, for a cell edited since the last parse. */
  parseRow(source: string): TableRow | undefined
  /** The live preview of the cell being written; none when read only. */
  cellPreview?: (text: string) => Extension
  /** Extensions whose keys go before the cell's own, as a list's do. */
  cellWriting?: () => Extension
  /** A cell's editor was made, and does not have the focus yet. */
  onCellOpen?: (editor: EditorView) => void
  openMenu?: (request: TableMenuRequest) => void
}

const tableHost = Facet.define<TableHost, TableHost | undefined>({
  combine: (hosts) => hosts[0],
})

/** Marks the table's own edits, which already know where the cursor goes. */
const ownEdit = Annotation.define<boolean>()
/** A table was just written at this place: show it without a new parse. */
const tableWritten = StateEffect.define<{ from: number; to: number }>({
  map: ({ from, to }, changes) => ({
    from: changes.mapPos(from, 1),
    to: changes.mapPos(to, 1),
  }),
})
const editorFocus = StateEffect.define<boolean>()

type TableEntry = {
  /** The widget's lines. */
  blockFrom: number
  /** The table's own start: after a list marker or a quote mark. */
  from: number
  to: number
  model: TableModel
  /** The parsed text of the cells, by their source. */
  parsed: ReadonlyMap<string, readonly PhrasingContent[]>
  indent: number
  /** Shown as source, because its source is being typed. */
  raw: boolean
  widget: TableWidget
}

const NO_NODES: TableEntry["parsed"] = new Map()

type TablesValue = {
  focused: boolean
  /** The last change was typed into the note's text, outside any table. */
  typed: boolean
  entries: readonly TableEntry[]
  decorations: DecorationSet
}

/** How many lists the table is in. */
function indentOf(constructs: readonly Construct[], from: number, to: number) {
  return constructs.filter(
    (one) => one.type === "listItem" && one.from <= from && one.to >= to,
  ).length
}

function makeEntry(
  state: EditorState,
  at: { from: number; to: number },
  previous?: TableEntry,
): TableEntry | null {
  const line = state.doc.lineAt(at.from)
  const to = state.doc.lineAt(at.to).to
  const source = state.sliceDoc(at.from, to)
  const model =
    previous?.model.source === source ? previous.model : readTable(source)
  if (!model) return null
  const lead = state.sliceDoc(line.from, at.from)
  const entry = {
    blockFrom: /^[\s>]*$/.test(lead) ? line.from : at.from,
    from: at.from,
    to,
    model,
    parsed: previous?.parsed ?? NO_NODES,
    indent: previous?.indent ?? 0,
    raw: previous?.raw ?? false,
  }
  return { ...entry, widget: widgetFor(state, entry, previous?.widget) }
}

function widgetFor(
  state: EditorState,
  entry: Omit<TableEntry, "widget">,
  previous?: TableWidget,
): TableWidget {
  const host = state.facet(tableHost)
  if (
    previous &&
    previous.host === host &&
    previous.model === entry.model &&
    previous.parsed === entry.parsed &&
    previous.indent === entry.indent
  )
    return previous
  return new TableWidget(host, entry.model, entry.parsed, entry.indent)
}

function parsedCells(model: TableModel, rows: readonly TableRow[]) {
  const parsed = new Map<string, readonly PhrasingContent[]>()
  for (const [r, row] of rows.entries()) {
    if (model.rows[r]?.cells.length !== row.children.length) continue
    for (const [c, cell] of row.children.entries())
      parsed.set(cellSource(model, r, c), cell.children)
  }
  return parsed
}

/** The tables of a fresh parse. */
function parsedEntries(state: EditorState, value: TablesValue): TableEntry[] {
  const constructs = state.field(constructsField)
  const head = state.selection.main.head
  return constructs.flatMap((construct) => {
    const { node } = construct
    if (node.type !== "table") return []
    const entry = makeEntry(state, construct)
    if (!entry) return []
    const known = value.entries.find(
      (other) => other.from <= entry.to && other.to >= entry.from,
    )
    entry.parsed = parsedCells(entry.model, node.children)
    entry.indent = indentOf(constructs, entry.from, entry.to)
    // Its source is being typed: it turns into a table once it is left.
    entry.raw =
      value.focused &&
      value.typed &&
      state.facet(tableHost)?.cellPreview !== undefined &&
      head >= entry.from &&
      head <= entry.to &&
      (!known || known.raw)
    entry.widget = widgetFor(state, entry, known?.widget)
    return [entry]
  })
}

function decorate(entries: readonly TableEntry[]): DecorationSet {
  const ranges: Range<Decoration>[] = []
  for (const { raw, widget, blockFrom, to } of entries)
    if (!raw)
      ranges.push(
        Decoration.replace({ widget, block: true }).range(blockFrom, to),
      )
  return Decoration.set(ranges, true)
}

function moved(entry: TableEntry, tr: Transaction): TableEntry | null {
  const { changes, state } = tr
  if (!changes.touchesRange(entry.blockFrom, entry.to))
    return {
      ...entry,
      blockFrom: changes.mapPos(entry.blockFrom, 1),
      from: changes.mapPos(entry.from, 1),
      to: changes.mapPos(entry.to, -1),
    }
  // An edit of the table, or its undoing, may add to either end of it.
  const inside =
    tr.annotation(ownEdit) || tr.isUserEvent("undo") || tr.isUserEvent("redo")
  const at = (side: 1 | -1) => {
    const from = changes.mapPos(entry.from, -side)
    let to = changes.mapPos(entry.to, side)
    while (to > from && /\s/.test(state.sliceDoc(to - 1, to))) to--
    return to > from ? makeEntry(state, { from, to }, entry) : null
  }
  return (inside ? at(1) : null) ?? at(-1)
}

const tablesField = StateField.define<TablesValue>({
  create(state) {
    const entries = parsedEntries(state, {
      focused: false,
      typed: false,
      entries: [],
      decorations: Decoration.none,
    })
    return {
      focused: false,
      typed: false,
      entries,
      decorations: decorate(entries),
    }
  },
  update(value, tr) {
    const { state, startState } = tr
    const focused =
      tr.effects.findLast((effect) => effect.is(editorFocus))?.value ??
      value.focused
    const typed = tr.docChanged
      ? !tr.annotation(ownEdit) &&
        (tr.isUserEvent("input") || tr.isUserEvent("delete"))
      : value.typed
    let entries = value.entries
    if (tr.docChanged) {
      entries = entries.flatMap((entry) => moved(entry, tr) ?? [])
    } else if (
      state.field(constructsField) !== startState.field(constructsField) ||
      state.facet(tableHost) !== startState.facet(tableHost)
    ) {
      entries = parsedEntries(state, { ...value, focused, typed })
    }
    for (const effect of tr.effects) {
      if (!effect.is(tableWritten)) continue
      const { from, to } = effect.value
      const entry = makeEntry(state, effect.value)
      entries = entries.filter((other) => other.to < from || other.from > to)
      if (entry)
        entries = [...entries, entry].toSorted((a, b) => a.from - b.from)
    }
    const { head } = state.selection.main
    if (entries.some((entry) => entry.raw))
      entries = entries.map((entry) =>
        entry.raw && (!focused || head < entry.from || head > entry.to)
          ? { ...entry, raw: false }
          : entry,
      )
    if (entries === value.entries)
      return focused === value.focused && typed === value.typed
        ? value
        : { ...value, focused, typed }
    return { focused, typed, entries, decorations: decorate(entries) }
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) => value.decorations),
})

/** The tables of a state; none in source mode. */
function tablesOf(state: EditorState): readonly TableEntry[] {
  return state.field(tablesField, false)?.entries ?? []
}

class TableWidget extends WidgetType {
  readonly host: TableHost | undefined
  readonly model: TableModel
  readonly parsed: TableEntry["parsed"]
  readonly indent: number

  constructor(
    host: TableHost | undefined,
    model: TableModel,
    parsed: TableEntry["parsed"],
    indent: number,
  ) {
    super()
    this.host = host
    this.model = model
    this.parsed = parsed
    this.indent = indent
  }

  eq(other: TableWidget) {
    return this === other
  }

  get estimatedHeight() {
    return this.model.rows.length * 37 + 28
  }

  toDOM(view: EditorView) {
    return new TableView(view, this).dom
  }

  updateDOM(dom: HTMLElement) {
    const table = tableViews.get(dom)
    table?.update(this)
    return table !== undefined
  }

  destroy(dom: HTMLElement) {
    tableViews.get(dom)?.destroy()
  }
}

type DrawnCell = { dom: HTMLTableCellElement; source: string; exact: boolean }
type DrawnRow = { dom: HTMLTableRowElement; cells: DrawnCell[] }

const tableViews = new WeakMap<HTMLElement, TableView>()
/** The cell being written, by the note's editor. */
const activeCells = new WeakMap<
  EditorView,
  { table: TableView; cell: DrawnCell; editor: EditorView }
>()

/** The editor the user writes in: the open table cell's, or the note's. */
export function writingEditor(view: EditorView): EditorView {
  return activeCells.get(view)?.editor ?? view
}

/** Puts the note's cursor where it is in the open cell, if one is. */
export function leaveCell(view: EditorView) {
  activeCells.get(view)?.table.syncCursor()
}

/** Marks a cell's text that came from the note. */
const fromNote = Annotation.define<boolean>()

const HANDLE = {
  column: "M4 8h.01M8 8h.01M12 8h.01",
  row: "M8 4v.01M8 8v.01M8 12v.01",
  add: "M8 4v8M4 8h8",
}

const DRAG_START_PX = 4

function rowKey(row: DrawnRow) {
  return row.cells.map((cell) => cell.source).join("\n")
}

function setName(button: HTMLElement, label: string) {
  button.setAttribute("aria-label", label)
  button.title = label
}

class TableView {
  readonly dom: HTMLElement
  private readonly view: EditorView
  private widget: TableWidget
  private readonly scroller: HTMLElement
  private readonly body: HTMLTableSectionElement
  private readonly head: HTMLTableSectionElement
  private rows: DrawnRow[] = []
  private controls?: {
    frame: HTMLElement
    column: HTMLButtonElement
    row: HTMLButtonElement
    /** Tints the column or row a menu or a drag is about. */
    mark: HTMLElement
    /** Where a dragged column or row would land. */
    drop: HTMLElement
    at: { row: number; column: number }
  }
  private readonly resized?: ResizeObserver
  /** What Select all selected in the open cell. */
  private selectedAll?: EditorSelection
  /** The place the open cell's name was made for. */
  private labelled = ""

  constructor(view: EditorView, widget: TableWidget) {
    this.view = view
    this.widget = widget
    const doc = view.dom.ownerDocument
    this.dom = doc.createElement("div")
    tableViews.set(this.dom, this)
    const frame = this.element("div", "rocky-table-frame", this.dom)
    this.scroller = this.element("div", "rocky-table-scroll", frame)
    const table = this.element("table", "", this.scroller)
    this.head = this.element("thead", "", table)
    this.body = this.element("tbody", "", table)
    if (widget.host?.cellPreview) {
      this.buildControls(frame)
      this.dom.addEventListener("mousedown", (event) => this.press(event))
      this.dom.addEventListener("contextmenu", (event) => this.pressMenu(event))
      if (typeof ResizeObserver !== "undefined") {
        this.resized = new ResizeObserver(() => this.place())
        this.resized.observe(table)
        this.resized.observe(this.scroller)
      }
    }
    this.draw()
  }

  private element<Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    className: string,
    parent?: HTMLElement,
  ): HTMLElementTagNameMap[Tag] {
    const element = this.view.dom.ownerDocument.createElement(tag)
    if (className) element.className = className
    parent?.append(element)
    return element
  }

  get model() {
    return this.widget.model
  }

  shows(entry: TableEntry) {
    return this.widget === entry.widget
  }

  /** The table in the note as it is now. */
  private get entry(): TableEntry | undefined {
    return tablesOf(this.view.state).find(
      (entry) => entry.widget === this.widget,
    )
  }

  private get active() {
    const active = activeCells.get(this.view)
    return active?.table === this ? active : undefined
  }

  update(widget: TableWidget) {
    const redraw = widget.host !== this.widget.host
    this.widget = widget
    this.draw(redraw)
    const active = this.active
    if (!active) return
    const at = this.placeOf(active.cell)
    if (!at) return this.close()
    const text = decodeCell(cellSource(this.model, at.row, at.column))
    const written = active.editor.state.doc.toString()
    if (written.trim() !== text)
      active.editor.dispatch({
        changes: smallestChange(written, text),
        annotations: fromNote.of(true),
      })
    this.label(active.editor, at.row, at.column)
  }

  destroy() {
    this.resized?.disconnect()
    const active = this.active
    if (active) {
      const focused = active.editor.hasFocus
      this.close()
      // Scrolled far away, or gone with an edit: keys go to the note.
      if (focused)
        queueMicrotask(() => {
          if (this.view.dom.isConnected && !activeCells.has(this.view))
            this.view.contentDOM.focus({ preventScroll: true })
        })
    }
    this.widget.host?.release(this.dom)
  }

  // Drawing

  private draw(redraw = false) {
    const { model, indent } = this.widget
    this.dom.className = "rocky-table"
    this.dom.style.setProperty("--rocky-table-indent", String(indent))
    const sources = model.rows.map((_, r) =>
      Array.from({ length: model.columns }, (_cell, c) =>
        cellSource(model, r, c),
      ),
    )
    // Rows alike at the top and at the bottom stay as they are, so an edit of
    // a long table draws only the rows it changed. The header never moves.
    const before = this.rows.map(rowKey)
    const after = sources.map((cells) => cells.join("\n"))
    const shorter = Math.min(before.length, after.length)
    let top = Math.min(1, shorter)
    while (top < shorter && before[top] === after[top]) top++
    let bottom = 0
    while (
      bottom < shorter - top &&
      before.at(-1 - bottom) === after.at(-1 - bottom)
    )
      bottom++
    const rows = this.rows.slice(0, top)
    const middle = this.rows.slice(top, this.rows.length - bottom)
    const kept = bottom ? this.rows.slice(-bottom) : []
    for (let r = top; r < after.length - bottom; r++) {
      const row = middle.shift() ?? {
        dom: this.element("tr", ""),
        cells: [],
      }
      if (row.dom.parentElement === null) {
        if (r === 0) this.head.append(row.dom)
        else
          this.body.insertBefore(
            row.dom,
            middle[0]?.dom ?? kept[0]?.dom ?? null,
          )
      }
      rows.push(row)
    }
    for (const row of middle) {
      this.widget.host?.release(row.dom)
      row.dom.remove()
    }
    this.rows = [...rows, ...kept]
    for (const [r, row] of this.rows.entries())
      this.drawRow(row, r, sources[r] ?? [], redraw)
    this.place()
  }

  private drawRow(
    row: DrawnRow,
    r: number,
    sources: readonly string[],
    redraw: boolean,
  ) {
    const { cells } = row
    if (cells.length !== sources.length) {
      const shorter = Math.min(cells.length, sources.length)
      let left = 0
      while (left < shorter && cells[left]?.source === sources[left]) left++
      let right = 0
      while (
        right < shorter - left &&
        cells.at(-1 - right)?.source === sources.at(-1 - right)
      )
        right++
      const added = sources.slice(left, sources.length - right).map(() => ({
        dom: this.element(r === 0 ? "th" : "td", ""),
        source: "",
        exact: true,
      }))
      const next = cells[cells.length - right]?.dom ?? null
      for (const cell of cells.splice(
        left,
        cells.length - right - left,
        ...added,
      )) {
        this.widget.host?.release(cell.dom)
        cell.dom.remove()
      }
      for (const cell of added) {
        if (r === 0) cell.dom.scope = "col"
        row.dom.insertBefore(cell.dom, next)
      }
    }
    const { parsed } = this.widget
    const { align } = this.model
    for (const [c, cell] of cells.entries()) {
      const source = sources[c] ?? ""
      const side = align[c] ?? ""
      if (cell.dom.style.textAlign !== side) cell.dom.style.textAlign = side
      const exact = parsed.has(source)
      if (cell.source === source && !redraw && (cell.exact || !exact)) continue
      cell.source = source
      if (this.active?.cell !== cell) this.drawCell(cell)
    }
  }

  private drawCell(cell: DrawnCell) {
    const { host, parsed } = this.widget
    host?.release(cell.dom)
    const known = parsed.get(cell.source)
    // Links may point to a definition elsewhere, which only the note's own
    // parse sees; other text reads the same on its own.
    // A footnote's number changes with the text around the table.
    cell.exact =
      !/\^\[|\[\^/.test(cell.source) &&
      (known !== undefined || !cell.source.includes("["))
    cell.dom.replaceChildren()
    if (!cell.source) return
    if (!known && !/[\\`*_~[\]<>&$=%^!@:]|www\./i.test(cell.source)) {
      cell.dom.textContent = cell.source
      return
    }
    const nodes =
      known ??
      host?.parseRow(`|${cell.source} |\n|-|`)?.children[0]?.children ??
      []
    this.drawNodes(nodes, cell.dom)
  }

  private drawNodes(nodes: readonly PhrasingContent[], parent: HTMLElement) {
    const formatting = formattingOf(nodes)
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]
      const pair = formatting.get(index)
      if (pair) {
        const inside = nodes.slice(index + 1, pair.end)
        this.drawNodes(inside, this.element(pair.tag, "", parent))
        index = pair.end
      } else if (node) this.drawInline(node, parent)
    }
  }

  private drawInline(node: PhrasingContent, parent: HTMLElement) {
    const nest = (
      tag: keyof HTMLElementTagNameMap,
      children: readonly PhrasingContent[],
      className = "",
    ) => {
      this.drawNodes(children, this.element(tag, className, parent))
    }
    // The Obsidian nodes are not in mdast's own types.
    const type: string = node.type
    const value =
      "value" in node ? (node.value ?? "").replaceAll("\\|", "|") : ""
    switch (type) {
      case "text":
        parent.append(value)
        return
      case "inlineCode":
        this.element("code", "cm-obsidian-code", parent).textContent = value
        return
      case "break":
        this.element("br", "", parent)
        return
      case "html":
        if (/^<br\s*\/?>$/i.test(value)) this.element("br", "", parent)
        else parent.append(value)
        return
      case "obsidianComment":
        return
      case "obsidianHighlight":
        this.drawHighlight(value, parent)
        return
      case "obsidianFootnote":
      case "footnoteReference":
        parent.append(
          this.widget.host?.renderInline(node, this.view) ??
            // Not numbered until the note is parsed again.
            ("label" in node ? `[^${node.label}]` : `^[${value}]`),
        )
        return
    }
    if (node.type === "strong") return nest("strong", node.children)
    if (node.type === "emphasis") return nest("em", node.children)
    if (node.type === "delete") return nest("del", node.children)
    const inline = this.widget.host?.renderInline(node, this.view)
    if (inline) parent.append(inline)
    else if (node.type === "link" || node.type === "linkReference")
      this.drawNodes(node.children, parent)
    else parent.append("alt" in node && node.alt ? node.alt : value)
  }

  private drawHighlight(value: string, parent: HTMLElement) {
    const { color, text } = readHighlight(value)
    const mark = this.element("mark", "", parent)
    mark.textContent = text
    if (color) mark.dataset.highlight = color
  }

  // The cell being written

  private placeOf(cell: DrawnCell) {
    for (const [row, { cells }] of this.rows.entries()) {
      const column = cells.indexOf(cell)
      if (column >= 0) return { row, column }
    }
    return undefined
  }

  private cellOf(target: EventTarget | null) {
    const dom =
      target instanceof Element ? target.closest<HTMLElement>("th, td") : null
    if (!dom || !this.dom.contains(dom)) return undefined
    for (const row of this.rows)
      for (const cell of row.cells) if (cell.dom === dom) return cell
    return undefined
  }

  /** A press on a cell opens it with the cursor where the press was. */
  private press(event: MouseEvent) {
    const cell = this.cellOf(event.target)
    if (!cell || event.defaultPrevented) return
    // The menu that opens says where the cursor goes.
    if (event.button === 2) event.preventDefault()
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.closest("a, button"))
      return
    if (this.active?.cell === cell) {
      // Beside the text of a cell taller than it.
      if (this.active.editor.dom.contains(event.target as Node)) return
    }
    event.preventDefault()
    const at = this.placeOf(cell)
    if (!at) return
    this.open(at.row, at.column, "end")
    // The editor takes the press over, so a drag selects from here on.
    const { clientX, clientY, detail, shiftKey } = event
    this.active?.editor.contentDOM.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        clientX,
        clientY,
        detail,
        shiftKey,
      }),
    )
  }

  /** Opens the menu of the cell that was pressed, or of the keyboard's. */
  private pressMenu(event: MouseEvent) {
    const cell = this.cellOf(event.target)
    const at = cell && this.placeOf(cell)
    if (!cell || !at) return
    event.preventDefault()
    // The note would open the menu of its text.
    event.stopPropagation()
    if (this.active?.cell !== cell) this.open(at.row, at.column, "end")
    const editor = this.active?.editor
    if (editor) this.openCellMenu(menuPlace(editor, event))
  }

  /** Puts the cursor in a cell; false when there is no such cell. */
  open(row: number, column: number, caret: number | "start" | "end" | "all") {
    const cell = this.rows[row]?.cells[column]
    const { host } = this.widget
    if (!cell || !host?.cellPreview) return false
    if (this.active?.cell !== cell) {
      const previous = activeCells.get(this.view)
      previous?.table.close()
      const text = decodeCell(cell.source)
      const editor = new EditorView({
        state: EditorState.create({
          doc: text,
          extensions: [
            host.cellWriting?.() ?? [],
            this.cellKeys(),
            keymap.of(standardKeymap),
            EditorView.contentAttributes.of(() => this.labels(cell)),
            // A cell is one line of the file.
            EditorState.transactionFilter.of((tr) =>
              tr.docChanged && tr.newDoc.lines > 1 ? oneLine(tr) : tr,
            ),
            host.cellPreview(text),
          ],
        }),
        dispatchTransactions: (transactions, target) => {
          target.update(transactions)
          const typed = transactions.findLast(
            (tr) => tr.docChanged && !tr.annotation(fromNote),
          )
          if (typed) this.write(cell, target, typed)
        },
      })
      host.onCellOpen?.(editor)
      host.release(cell.dom)
      cell.dom.replaceChildren(editor.dom)
      cell.dom.dataset.active = ""
      activeCells.set(this.view, { table: this, cell, editor })
      this.selectedAll = undefined
      this.dom.dataset.writing = ""
      if (this.controls) this.controls.at = { row, column }
    }
    const { editor } = this.active ?? {}
    if (!editor) return false
    const { length } = editor.state.doc
    const head =
      typeof caret === "number"
        ? Math.min(caret, length)
        : caret === "start"
          ? 0
          : length
    editor.dispatch({
      selection: { anchor: caret === "all" ? 0 : head, head },
    })
    editor.focus()
    this.syncCursor()
    cell.dom.scrollIntoView?.({ block: "nearest", inline: "nearest" })
    this.place()
    return true
  }

  /** The note's own cursor follows, so undo comes back to the open cell. */
  syncCursor() {
    const { active } = this
    const at = active && this.placeOf(active.cell)
    if (!at) return
    const position = this.notePosition(at.row, at.column, active.editor)
    if (
      position !== undefined &&
      this.view.state.selection.main.head !== position
    )
      this.view.dispatch({
        selection: { anchor: position },
        annotations: ownEdit.of(true),
      })
  }

  /** Draws the open cell again, as text. */
  close() {
    const { active } = this
    if (!active) return
    activeCells.delete(this.view)
    active.editor.destroy()
    delete active.cell.dom.dataset.active
    delete this.dom.dataset.writing
    this.drawCell(active.cell)
    this.place()
  }

  private notePosition(row: number, column: number, editor: EditorView) {
    const { entry } = this
    const line = this.model.rows[row]
    const cell = line?.cells[column]
    if (!entry || !line) return undefined
    return entry.from + (cell ? positionIn(cell, editor) : line.end)
  }

  /** Writes the cell's text into the note. */
  private write(cell: DrawnCell, editor: EditorView, typed: Transaction) {
    const at = this.placeOf(cell)
    const { entry } = this
    if (!at || !entry) return
    // A space at either end is the cell's padding; it is written once more
    // text follows it.
    const source = encodeCell(editor.state.doc.toString().trim())
    const changes = setCell(this.model, at.row, at.column, source)
    if (changes.length === 0) return
    // One transaction: a cursor moved on its own would end the undo step.
    let after = this.model.source
    for (const change of changes.toReversed())
      after =
        after.slice(0, change.from) + change.insert + after.slice(change.to)
    const written = readTable(after)?.rows[at.row]?.cells[at.column]
    const isolated = typed.annotation(isolateHistory)
    this.view.dispatch({
      changes: shifted(changes, entry.from),
      selection: written && {
        anchor: entry.from + positionIn(written, editor),
      },
      annotations: isolated
        ? [ownEdit.of(true), isolateHistory.of(isolated)]
        : ownEdit.of(true),
      userEvent: userEventOf(typed),
    })
  }

  private labels(cell: DrawnCell): Record<string, string> {
    const at = this.placeOf(cell)
    if (!at) return {}
    const name =
      decodeCell(cellSource(this.model, 0, at.column)) ||
      `Column ${at.column + 1}`
    return {
      "aria-label":
        at.row === 0
          ? `Header of column ${at.column + 1}`
          : `${name}, row ${at.row}`,
      "aria-multiline": "false",
      "aria-keyshortcuts": isMac() ? "Meta+." : "Control+.",
    }
  }

  /** Its place in the table may have changed under the open cell. */
  private label(editor: EditorView, row: number, column: number) {
    if (this.controls) this.controls.at = { row, column }
    const place = `${row} ${column} ${cellSource(this.model, 0, column)}`
    if (place === this.labelled) return
    this.labelled = place
    editor.dispatch({ annotations: fromNote.of(true) })
  }

  // Moving between cells

  private cellKeys(): Extension {
    const go = (rows: number, columns: number) => () => {
      const { active } = this
      const at = active && this.placeOf(active.cell)
      if (!at) return true
      const { columns: width, rows: lines } = this.model
      if (columns !== 0) {
        const index = at.row * width + at.column + columns
        if (index < 0) return true
        if (index >= lines.length * width)
          this.edit((model) => insertRow(model, lines.length))
        else this.open(Math.floor(index / width), index % width, "all")
        return true
      }
      const row = at.row + rows
      if (row < 0) this.leave(-1)
      else if (row >= lines.length) this.leave(1)
      else this.open(row, at.column, "end")
      return true
    }
    const vertical = (direction: 1 | -1) => (editor: EditorView) => {
      const { main } = editor.state.selection
      const next = editor.moveVertically(main, direction > 0)
      // Still inside a cell of several lines.
      const from = editor.coordsAtPos(main.head)
      const to = editor.coordsAtPos(next.head)
      if (next.head !== main.head && from && to && to.top !== from.top)
        return false
      return go(direction, 0)()
    }
    const sideways = (direction: 1 | -1) => (editor: EditorView) => {
      const { main } = editor.state.selection
      const edge = direction > 0 ? editor.state.doc.length : 0
      if (!main.empty || main.head !== edge) return false
      const at = this.active && this.placeOf(this.active.cell)
      if (!at) return false
      const { columns, rows } = this.model
      const index = at.row * columns + at.column + direction
      if (index < 0 || index >= rows.length * columns) this.leave(direction)
      else
        this.open(
          Math.floor(index / columns),
          index % columns,
          direction > 0 ? "start" : "end",
        )
      return true
    }
    const enter = () => {
      const at = this.active && this.placeOf(this.active.cell)
      if (!at) return true
      const { rows, columns } = this.model
      if (at.row < rows.length - 1) return go(1, 0)()
      // Enter on an empty last row leaves the table, as it leaves a list.
      const empty = Array.from({ length: columns }, (_, c) =>
        cellSource(this.model, at.row, c),
      ).every((source) => source === "")
      if (empty && at.row > 0) {
        if (at.row > 1) this.edit((model) => deleteRow(model, at.row), false)
        this.leave(1)
      } else this.edit((model) => insertRow(model, rows.length, at.column))
      return true
    }
    const history = (command: typeof undo) => () => {
      const at = this.active && this.placeOf(this.active.cell)
      command(this.view)
      followSelection(this.view, at)
      return true
    }
    const shift = (by: 1 | -1) => () => {
      this.edit((model, at) => moveRow(model, at.row, at.row + by, at.column))
      return true
    }
    return Prec.highest(
      keymap.of([
        { key: "Tab", run: go(0, 1), shift: go(0, -1) },
        {
          key: "Enter",
          run: enter,
          shift: (editor) => {
            editor.dispatch(editor.state.replaceSelection("<br>"), {
              userEvent: "input",
            })
            return true
          },
        },
        { key: "ArrowDown", run: vertical(1) },
        { key: "ArrowUp", run: vertical(-1) },
        { key: "ArrowRight", run: sideways(1) },
        { key: "ArrowLeft", run: sideways(-1) },
        { key: "Alt-ArrowDown", run: shift(1) },
        { key: "Alt-ArrowUp", run: shift(-1) },
        {
          key: "Escape",
          run: () => {
            this.leave(1)
            return true
          },
        },
        { key: "Mod-.", run: () => this.openCellMenu() },
        { key: "Mod-z", run: history(undo), shift: history(redo) },
        { key: "Mod-y", run: history(redo) },
        {
          key: "Mod-a",
          run: (editor) => {
            // Once for the cell, and once more for the whole note.
            const again = this.selectedAll?.eq(editor.state.selection)
            editor.dispatch({
              selection: { anchor: 0, head: editor.state.doc.length },
            })
            this.selectedAll = editor.state.selection
            if (!again) return true
            this.view.focus()
            return selectAll(this.view)
          },
        },
      ]),
    )
  }

  /** Puts the cursor on the line after the table, or before it. */
  private leave(direction: 1 | -1) {
    const { view, entry } = this
    if (!entry) return
    const { doc } = view.state
    const lineBreak = this.model.source.includes("\r\n") ? "\r\n" : "\n"
    const before = doc.lineAt(entry.from).from
    const first = before <= frontmatterLength(doc.toString())
    if (direction > 0)
      view.dispatch({
        // The last line of the note has no line after it yet.
        changes:
          entry.to === doc.length
            ? { from: entry.to, insert: lineBreak }
            : undefined,
        selection: {
          anchor:
            entry.to === doc.length
              ? entry.to + lineBreak.length
              : entry.to + 1,
        },
        scrollIntoView: true,
      })
    else
      view.dispatch({
        // Nothing to write on above it: the note starts here.
        changes: first ? { from: before, insert: lineBreak } : undefined,
        selection: {
          anchor: first
            ? before
            : before - (doc.sliceString(before - 2, before) === "\r\n" ? 2 : 1),
        },
        scrollIntoView: true,
      })
    view.focus()
  }

  // Rows and columns

  /** Applies an edit of the table and goes to the cell it names. */
  private edit(
    make: (
      model: TableModel,
      at: { row: number; column: number },
    ) => TableEdit | null,
    follow = true,
  ) {
    const { entry, controls, view } = this
    if (!entry || !controls) return
    const active = this.active
    const at = (active && this.placeOf(active.cell)) ?? controls.at
    const edit = make(this.model, at)
    if (!edit) return
    if (edit.changes.length)
      view.dispatch({
        changes: shifted(edit.changes, entry.from),
        annotations: ownEdit.of(true),
        userEvent: "input.table",
      })
    controls.at = { row: edit.row, column: edit.column }
    if (follow) this.open(edit.row, edit.column, "end")
  }

  private deleteTable() {
    const { entry, view } = this
    if (!entry) return
    view.dispatch({
      changes: {
        from: entry.from,
        to:
          entry.from +
          Math.max(this.model.dashes.end, this.model.rows.at(-1)?.end ?? 0),
      },
      selection: { anchor: entry.from },
      annotations: ownEdit.of(true),
      userEvent: "delete.table",
      scrollIntoView: true,
    })
    view.focus()
  }

  private rowActions(row: number, column: number): TableAction[][] {
    const last = this.model.rows.length - 1
    const alt = isMac() ? "⌥" : "Alt+"
    return [
      [
        {
          label: "Insert row above",
          disabled: row === 0,
          run: () => this.edit((model) => insertRow(model, row, column)),
        },
        {
          label: "Insert row below",
          run: () => this.edit((model) => insertRow(model, row + 1, column)),
        },
      ],
      [
        {
          label: "Move row up",
          shortcut: `${alt}↑`,
          disabled: row < 2,
          run: () => this.edit((model) => moveRow(model, row, row - 1, column)),
        },
        {
          label: "Move row down",
          shortcut: `${alt}↓`,
          disabled: row === 0 || row === last,
          run: () => this.edit((model) => moveRow(model, row, row + 1, column)),
        },
      ],
      [
        {
          label: "Delete row",
          disabled: row === 0,
          run: () => this.edit((model) => deleteRow(model, row, column)),
        },
      ],
    ]
  }

  private columnActions(row: number, column: number): TableAction[][] {
    const { columns, align } = this.model
    const side = (label: string, value: Align): TableAction => ({
      label,
      checked: (align[column] ?? "left") === value,
      run: () =>
        this.edit((model) =>
          (align[column] ?? "left") === value
            ? { changes: [], row, column }
            : setAlign(model, column, value, row),
        ),
    })
    return [
      [
        side("Align left", "left"),
        side("Align centre", "center"),
        side("Align right", "right"),
      ],
      [
        {
          label: "Insert column left",
          run: () => this.edit((model) => insertColumn(model, column, row)),
        },
        {
          label: "Insert column right",
          run: () => this.edit((model) => insertColumn(model, column + 1, row)),
        },
      ],
      [
        {
          label: "Move column left",
          disabled: column === 0,
          run: () =>
            this.edit((model) => moveColumn(model, column, column - 1, row)),
        },
        {
          label: "Move column right",
          disabled: column === columns - 1,
          run: () =>
            this.edit((model) => moveColumn(model, column, column + 1, row)),
        },
      ],
      [
        {
          label: "Delete column",
          disabled: column < align.length && align.length < 2,
          run: () => this.edit((model) => deleteColumn(model, column, row)),
        },
      ],
    ]
  }

  private openMenu(
    label: string,
    anchor: MenuAnchor,
    groups: TableAction[][],
    { mark, writing }: { mark?: "row" | "column"; writing?: boolean } = {},
  ) {
    const { host } = this.widget
    const { controls } = this
    if (!host?.openMenu || !controls) return
    this.dom.dataset.menu = ""
    if (mark) this.mark(mark, controls.at[mark])
    const last = groups.at(-1)
    last?.push({ label: "Delete table", run: () => this.deleteTable() })
    host.openMenu({
      label,
      anchor,
      writing,
      groups,
      onClose: () => {
        delete this.dom.dataset.menu
        controls.mark.hidden = true
      },
    })
  }

  /** The keyboard's way to every action on the cell's row and column. */
  private openCellMenu(anchor?: MenuAnchor) {
    const cell = this.active?.cell
    const at = cell && this.placeOf(cell)
    if (!cell || !at || !this.controls) return true
    this.controls.at = at
    this.openMenu(
      "Row and column of this cell",
      anchor ?? cell.dom,
      [
        ...this.rowActions(at.row, at.column),
        ...this.columnActions(at.row, at.column),
      ],
      { writing: true },
    )
    return true
  }

  private buildControls(frame: HTMLElement) {
    const button = (kind: string, label: string, icon: string) => {
      const element = this.element(
        "button",
        `rocky-table-control rocky-table-${kind}`,
        frame,
      )
      element.type = "button"
      // Tab goes through the cells; the keyboard has the cell's own menu.
      element.tabIndex = -1
      element.setAttribute("aria-label", label)
      element.title = label
      const svg = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${icon}"/></svg>`
      element.innerHTML = svg
      // The cell being written keeps the focus, and the keyboard of a phone.
      element.addEventListener("mousedown", (event) => event.preventDefault())
      return element
    }
    const column = button("column", "Column options", HANDLE.column)
    const row = button("row", "Row options", HANDLE.row)
    const addColumn = button("add-column", "Add column", HANDLE.add)
    const addRow = button("add-row", "Add row", HANDLE.add)
    const mark = this.element("div", "rocky-table-mark", frame)
    const drop = this.element("div", "rocky-table-drop", frame)
    mark.hidden = true
    drop.hidden = true
    const controls = {
      frame,
      column,
      row,
      mark,
      drop,
      at: { row: 0, column: 0 },
    }
    this.controls = controls

    addColumn.addEventListener("click", () =>
      this.edit((model) => insertColumn(model, model.columns)),
    )
    addRow.addEventListener("click", () =>
      this.edit((model) => insertRow(model, model.rows.length)),
    )
    column.setAttribute("aria-haspopup", "menu")
    row.setAttribute("aria-haspopup", "menu")
    this.dragHandle(column, "column")
    this.dragHandle(row, "row")
    frame.addEventListener("pointerover", (event) => {
      if (event.pointerType !== "mouse" || event.buttons) return
      if (this.dom.dataset.menu !== undefined) return
      const cell = this.cellOf(event.target)
      const at = cell && this.placeOf(cell)
      if (!at) return
      controls.at = at
      this.place()
    })
    frame.addEventListener("pointerleave", () => {
      if (this.dom.dataset.menu !== undefined) return
      const active = this.active
      const at = active && this.placeOf(active.cell)
      if (at) controls.at = at
      this.place()
    })
    this.scroller.addEventListener("scroll", () => this.place(), {
      passive: true,
    })
  }

  /** A handle opens its menu when pressed, and moves its row or column when
   * dragged. */
  private dragHandle(handle: HTMLButtonElement, axis: "row" | "column") {
    let start: { x: number; y: number; id: number } | undefined
    let target: number | undefined
    let dragged = false
    const finish = () => {
      start = undefined
      target = undefined
      delete this.dom.dataset.dragging
      if (!this.controls) return
      this.controls.mark.hidden = true
      this.controls.drop.hidden = true
    }
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return
      dragged = false
      start = { x: event.clientX, y: event.clientY, id: event.pointerId }
      handle.setPointerCapture?.(event.pointerId)
    })
    handle.addEventListener("pointermove", (event) => {
      if (!start || !this.controls) return
      const { at } = this.controls
      const travel =
        axis === "row" ? event.clientY - start.y : event.clientX - start.x
      if (!dragged && Math.abs(travel) < DRAG_START_PX) return
      // The header is not a row that can move.
      if (axis === "row" && at.row === 0) return
      dragged = true
      this.dom.dataset.dragging = axis
      const box = this.scroller.getBoundingClientRect()
      if (axis === "column") {
        if (event.clientX > box.right - 24) this.scroller.scrollLeft += 12
        if (event.clientX < box.left + 24) this.scroller.scrollLeft -= 12
      }
      this.mark(axis, at[axis])
      target = this.dropAt(axis, axis === "row" ? event.clientY : event.clientX)
    })
    handle.addEventListener("pointerup", () => {
      const to = target
      const from = this.controls?.at
      finish()
      if (!dragged || to === undefined || !from || to === from[axis]) return
      this.edit((model) =>
        axis === "row"
          ? moveRow(model, from.row, to, from.column)
          : moveColumn(model, from.column, to, from.row),
      )
    })
    handle.addEventListener("pointercancel", () => {
      dragged = true
      finish()
    })
    handle.addEventListener("click", (event) => {
      // The click that ends a drag; one from the keyboard has no press.
      if (dragged && event.detail > 0) return
      if (!this.controls) return
      const { row, column } = this.controls.at
      if (axis === "row")
        this.openMenu("Row options", handle, this.rowActions(row, column), {
          mark: axis,
        })
      else
        this.openMenu(
          "Column options",
          handle,
          this.columnActions(row, column),
          { mark: axis },
        )
    })
  }

  /** Shows the gap nearest the pointer, and returns where that puts the
   * dragged row or column. */
  private dropAt(axis: "row" | "column", pointer: number) {
    const { controls } = this
    if (!controls) return undefined
    const from = controls.at[axis]
    const boxes =
      axis === "row"
        ? this.rows.slice(1).map((row) => row.dom.getBoundingClientRect())
        : (this.rows[0]?.cells ?? []).map((cell) =>
            cell.dom.getBoundingClientRect(),
          )
    const first = axis === "row" ? 1 : 0
    let gap = boxes.findIndex((box) =>
      axis === "row"
        ? pointer < (box.top + box.bottom) / 2
        : pointer < (box.left + box.right) / 2,
    )
    if (gap < 0) gap = boxes.length
    const box = boxes[Math.min(gap, boxes.length - 1)]
    if (!box) return undefined
    const frame = controls.frame.getBoundingClientRect()
    const after = gap === boxes.length
    const { drop } = controls
    drop.hidden = false
    drop.dataset.axis = axis
    const offset =
      axis === "row"
        ? (after ? box.bottom : box.top) - frame.top
        : (after ? box.right : box.left) - frame.left
    drop.style.transform =
      axis === "row" ? `translateY(${offset}px)` : `translateX(${offset}px)`
    const to = gap + first
    return to > from ? to - 1 : to
  }

  /** Tints a whole row or column. */
  private mark(axis: "row" | "column", index: number) {
    const { controls } = this
    if (!controls) return
    const cell =
      axis === "row" ? this.rows[index]?.dom : this.rows[0]?.cells[index]?.dom
    if (!cell) return
    const frame = controls.frame.getBoundingClientRect()
    const view = this.scroller.getBoundingClientRect()
    const box = cell.getBoundingClientRect()
    const { mark } = controls
    const left = axis === "row" ? view.left : Math.max(box.left, view.left)
    const right = axis === "row" ? view.right : Math.min(box.right, view.right)
    const top = axis === "row" ? box.top : view.top
    const bottom = axis === "row" ? box.bottom : view.bottom
    mark.hidden = false
    mark.style.left = `${left - frame.left}px`
    mark.style.top = `${top - frame.top}px`
    mark.style.width = `${Math.max(right - left, 0)}px`
    mark.style.height = `${bottom - top}px`
  }

  /** Puts the handles by the cell they act on. */
  private place() {
    this.view.requestMeasure({
      key: this,
      read: () => {
        const { controls } = this
        const { row, column } = controls?.at ?? { row: 0, column: 0 }
        const cell = this.rows[row]?.cells[column]
        if (!controls || !cell || !this.dom.isConnected) return undefined
        const frame = controls.frame.getBoundingClientRect()
        const view = this.scroller.getBoundingClientRect()
        const box = cell.dom.getBoundingClientRect()
        return {
          x: (box.left + box.right) / 2 - frame.left,
          y: (box.top + box.bottom) / 2 - frame.top,
          left: view.left - frame.left,
          right: view.right - frame.left,
          top: view.top - frame.top,
          row,
          column,
        }
      },
      write: (at) => {
        const { controls } = this
        if (!at || !controls) return
        // The column's middle may be scrolled out of the table's box.
        controls.column.hidden = at.x < at.left || at.x > at.right
        controls.column.style.transform = `translate(${at.x}px, ${at.top}px) translate(-50%, -50%)`
        controls.row.style.transform = `translate(${at.left}px, ${at.y}px) translate(-50%, -50%)`
        setName(controls.column, `Options for column ${at.column + 1}`)
        setName(
          controls.row,
          at.row === 0
            ? "Options for the header row"
            : `Options for row ${at.row}`,
        )
      },
    })
  }
}

/** Where the cell editor's cursor is in the table's source. */
function positionIn(cell: { from: number; to: number }, editor: EditorView) {
  const { doc, selection } = editor.state
  const before = doc.sliceString(0, selection.main.head).trimStart()
  return Math.min(cell.from + encodeCell(before).length, cell.to)
}

function userEventOf(tr: Transaction): string {
  for (const event of ["input.type.compose", "input.type", "input.paste"])
    if (tr.isUserEvent(event)) return event
  return tr.isUserEvent("delete") ? "delete.backward" : "input"
}

function shifted(
  changes: readonly { from: number; to: number; insert: string }[],
  by: number,
): ChangeSpec {
  return changes.map(({ from, to, insert }) => ({
    from: from + by,
    to: to + by,
    insert,
  }))
}

function flat(text: string) {
  return text.replace(/\s*\n$/, "").replace(/[ \t]*\r?\n[ \t]*/g, "<br>")
}

/** Turns the line breaks a transaction adds into the ones a cell can have. */
function oneLine(tr: Transaction) {
  const text = tr.newDoc.toString()
  const head = flat(text.slice(0, tr.newSelection.main.head)).length
  const after = flat(text)
  return {
    changes: {
      from: 0,
      to: tr.startState.doc.length,
      insert: after,
    },
    selection: EditorSelection.cursor(Math.min(head, after.length)),
    userEvent: "input.paste",
  }
}

/** The table the note's cursor is in, when it is shown as a table. */
function tableAtCursor(state: EditorState): TableEntry | undefined {
  const { main } = state.selection
  if (!main.empty) return undefined
  return tablesOf(state).find(
    (entry) =>
      !entry.raw && main.head >= entry.blockFrom && main.head <= entry.to,
  )
}

function viewOf(view: EditorView, entry: TableEntry): TableView | undefined {
  for (const dom of view.contentDOM.querySelectorAll<HTMLElement>(
    ".rocky-table",
  )) {
    const table = tableViews.get(dom)
    if (table?.shows(entry)) return table
  }
  return undefined
}

/** Moves the focus to where the note's cursor is: a table's cell, or the text
 * outside tables. */
function followSelection(
  view: EditorView,
  /** The cell the cursor was in. */
  from?: { row: number; column: number },
) {
  const entry = tableAtCursor(view.state)
  if (!entry) {
    view.focus()
    view.dispatch({ scrollIntoView: true })
    return
  }
  const offset = view.state.selection.main.head - entry.from
  const place = cellAt(entry.model, offset)
  const line = entry.model.rows[place.row]
  // A cell the row lacks has the row's end for its place.
  if (
    from?.row === place.row &&
    line &&
    from.column >= line.cells.length &&
    offset >= line.end
  )
    place.column = from.column
  if (viewOf(view, entry)?.open(place.row, place.column, place.text)) return
  // The table is scrolled away, and is drawn once it is back.
  view.dispatch({ effects: EditorView.scrollIntoView(entry.from) })
  setTimeout(() => {
    const back = tableAtCursor(view.state)
    if (back) viewOf(view, back)?.open(place.row, place.column, place.text)
  }, 50)
}

const followCursor = ViewPlugin.fromClass(
  class {
    private readonly view: EditorView
    private due = false

    constructor(view: EditorView) {
      this.view = view
    }

    update(update: ViewUpdate) {
      if (update.focusChanged && update.view.hasFocus) this.schedule()
      else if (
        (update.selectionSet ||
          update.docChanged ||
          tablesOf(update.state) !== tablesOf(update.startState)) &&
        !update.transactions.some((tr) => tr.annotation(ownEdit))
      )
        this.schedule()
    }

    /** The note's cursor never stays inside a table: its cell takes it. */
    schedule() {
      if (this.due) return
      this.due = true
      queueMicrotask(() => {
        this.due = false
        const { view } = this
        if (!view.dom.isConnected || !view.hasFocus) return
        if (view.composing) return
        if (tableAtCursor(view.state)) followSelection(view)
        else activeCells.get(view)?.table.close()
      })
    }

    destroy() {
      activeCells.get(this.view)?.table.close()
    }
  },
)

/** Keys next to a table, and typing one. */
const noteKeys = Prec.high(
  keymap.of([
    {
      key: "ArrowDown",
      run: (view) => enterTable(view, 1, true),
    },
    { key: "ArrowUp", run: (view) => enterTable(view, -1, true) },
    { key: "ArrowRight", run: (view) => enterTable(view, 1, false) },
    { key: "ArrowLeft", run: (view) => enterTable(view, -1, false) },
    { key: "Backspace", run: (view) => eraseTowards(view, -1) },
    { key: "Delete", run: (view) => eraseTowards(view, 1) },
    { key: "Enter", run: typeTable },
  ]),
)

/** The table right after, or before, the cursor's line. */
function neighbour(state: EditorState, direction: 1 | -1) {
  const { main } = state.selection
  if (!main.empty) return undefined
  const line = state.doc.lineAt(main.head)
  return tablesOf(state).find(
    (entry) =>
      !entry.raw &&
      (direction > 0
        ? entry.blockFrom === line.to + 1
        : entry.to === line.from - 1),
  )
}

function openEdge(
  view: EditorView,
  entry: TableEntry,
  direction: 1 | -1,
  last = false,
) {
  const { rows, columns } = entry.model
  return (
    viewOf(view, entry)?.open(
      direction > 0 ? 0 : rows.length - 1,
      last ? columns - 1 : 0,
      direction > 0 ? "start" : "end",
    ) ?? false
  )
}

function enterTable(view: EditorView, direction: 1 | -1, vertical: boolean) {
  const entry = neighbour(view.state, direction)
  if (!entry) return false
  const { main } = view.state.selection
  const line = view.state.doc.lineAt(main.head)
  if (vertical) {
    // The line may be wrapped, with more of it on the way.
    const { head } = view.moveVertically(main, direction > 0)
    if (head >= line.from && head <= line.to && head !== main.head) return false
  } else if (main.head !== (direction > 0 ? line.to : line.from)) return false
  return openEdge(view, entry, direction, !vertical && direction < 0)
}

/** Backspace after a table, or Delete before it, would join a line to it. */
function eraseTowards(view: EditorView, direction: 1 | -1) {
  const entry = neighbour(view.state, direction)
  if (!entry) return false
  const { main } = view.state.selection
  const line = view.state.doc.lineAt(main.head)
  if (main.head !== (direction > 0 ? line.to : line.from)) return false
  return openEdge(view, entry, direction, direction < 0)
}

function inCode(state: EditorState, at: number) {
  for (
    let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(
      state,
    ).resolveInner(at, -1);
    node;
    node = node.parent
  )
    if (/^(FencedCode|CodeBlock|CodeText|HTMLBlock)$/.test(node.name))
      return true
  return at < frontmatterLength(state.doc.toString())
}

/** Where a row starts on its line, after quote marks and indentation. */
function rowStart(line: { from: number; text: string }) {
  return line.from + (/^[\s>]*/.exec(line.text)?.[0].length ?? 0)
}

/** Enter after a typed `| header |` row, or after its dashes, makes the rest
 * of the table and goes to its first empty cell. */
function typeTable(view: EditorView) {
  const { state } = view
  const { main } = state.selection
  if (!main.empty) return false
  const line = state.doc.lineAt(main.head)
  if (state.sliceDoc(main.head, line.to).trim() || !line.text.includes("|"))
    return false
  const lineBreak = line.text.endsWith("\r") ? "\r\n" : "\n"
  const at = line.from + line.text.trimEnd().length
  const typed = lineCells(line.text)
  const above = line.number > 1 ? state.doc.line(line.number - 1) : undefined
  const prefix = /^[\s>]*/.exec(line.text)?.[0] ?? ""
  const row = `${lineBreak}${prefix}|${"  |".repeat(typed.cells)}`
  let from = rowStart(line)
  let insert: string
  if (typed.dashes) {
    if (!above || lineCells(above.text).cells !== typed.cells) return false
    from = rowStart(above)
    insert = row
  } else if (typed.header && !(above && above.text.includes("|"))) {
    const below =
      line.number < state.doc.lines ? state.doc.line(line.number + 1).text : ""
    if (below.trim()) return false
    insert = `${lineBreak}${prefix}|${" --- |".repeat(typed.cells)}${row}`
  } else return false
  if (inCode(state, main.head)) return false
  const end = at + insert.length
  view.dispatch({
    changes: { from: at, insert },
    selection: { anchor: end - typed.cells * 3 + 1 },
    effects: tableWritten.of({ from, to: end }),
    userEvent: "input",
    scrollIntoView: true,
  })
  return true
}

/** Text right below a table is a row of it. A blank line between them keeps
 * out what is typed or pasted there, and no command joins a line to a table or
 * moves one into it. */
const apart = EditorState.transactionFilter.of((tr) => {
  const typed = tr.isUserEvent("input")
  const erased = tr.isUserEvent("delete")
  if (!tr.docChanged || tr.annotation(ownEdit)) return tr
  if (!typed && !erased && !tr.isUserEvent("move")) return tr
  // What is selected is deleted as asked, tables too.
  const strict =
    !typed && tr.startState.selection.ranges.every((range) => range.empty)
  const breaks: { from: number; insert: string }[] = []
  for (const { raw, from, to, model } of tablesOf(tr.startState)) {
    if (raw) continue
    const doc = tr.newDoc
    const end = tr.changes.mapPos(to, -1)
    const line = doc.lineAt(end)
    const start = tr.changes.mapPos(from, 1)
    const intact =
      end === line.to &&
      doc.sliceString(start, end) === model.source &&
      doc.sliceString(doc.lineAt(start).from, start) ===
        tr.startState.sliceDoc(tr.startState.doc.lineAt(from).from, from)
    if (!intact) {
      if (strict) return []
      continue
    }
    if (line.number === doc.lines) continue
    const old = tr.startState.doc.lineAt(to)
    const wasBelow =
      old.number < tr.startState.doc.lines
        ? tr.startState.doc.line(old.number + 1).text
        : ""
    const below = doc.line(line.number + 1)
    if (below.text === wasBelow || /^[\s>]*(\||$)/.test(below.text)) continue
    // The blank line stays, and Backspace goes on from it.
    if (strict && !tr.isUserEvent("delete.line"))
      return erased ? { selection: { anchor: to + 1 } } : []
    const quote = /^[ \t]*>[\s>]*/.exec(below.text)?.[0] ?? ""
    // A quote below a table outside it is no row.
    if (quote && !model.dashes.prefix.includes(">")) continue
    const lineBreak = model.source.includes("\r\n") ? "\r\n" : "\n"
    breaks.push({ from: below.from, insert: quote.trimEnd() + lineBreak })
  }
  return breaks.length ? [tr, { changes: breaks, sequential: true }] : tr
})

/** A link put into a cell from outside it, such as by a command, keeps to the
 * cell: its pipes are escaped. */
const insideCell = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input") || tr.annotation(ownEdit))
    return tr
  const changes: { from: number; to: number; insert: string }[] = []
  let escaped = false
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const text = inserted.toString()
    const inCell = tablesOf(tr.startState).some(
      ({ raw, model, from: start }) =>
        !raw &&
        model.rows.some((row) =>
          row.cells.some(
            (cell) => from >= start + cell.start && to <= start + cell.end,
          ),
        ),
    )
    const insert = inCell ? encodeCell(text) : text
    if (insert !== text) escaped = true
    changes.push({ from, to, insert })
  })
  return escaped ? { changes, userEvent: "input.paste" } : tr
})

/** Tables, drawn and edited in place, for a Markdown note's live preview. */
export function markdownTables(host: TableHost): Extension {
  return [
    tableHost.of(host),
    tablesField,
    host.cellPreview
      ? [
          followCursor,
          noteKeys,
          apart,
          insideCell,
          EditorView.focusChangeEffect.of((_state, focusing) =>
            editorFocus.of(focusing),
          ),
        ]
      : [],
  ]
}

/** Writes an empty table at the cursor, ready to type its first header. */
export function insertTable(view: EditorView) {
  const { state } = view
  const { doc } = state
  const top = frontmatterLength(doc.toString())
  let line = doc.lineAt(Math.max(state.selection.main.head, top))
  const inside = tablesOf(state).find(
    (entry) => line.from <= entry.to && line.to >= entry.blockFrom,
  )
  if (inside) line = doc.lineAt(inside.to)
  const lineBreak = doc.line(1).text.endsWith("\r") ? "\r\n" : "\n"
  const blank = !line.text.trim()
  const text = (number: number) =>
    number >= 1 && number <= doc.lines ? doc.line(number).text.trim() : ""
  const at = blank ? line.from : line.from + line.text.replace(/\r$/, "").length
  const before = blank
    ? text(line.number - 1) && line.from > top
      ? lineBreak
      : ""
    : top === doc.length // The note is all frontmatter.
      ? lineBreak
      : lineBreak + lineBreak
  const after = text(line.number + 1) ? lineBreak : ""
  const table = emptyTable(2, lineBreak)
  const from = at + before.length
  view.dispatch({
    changes: { from: at, insert: before + table + after },
    selection: { anchor: from + 2 },
    effects: tableWritten.of({ from, to: from + table.length }),
    userEvent: "input.table",
    annotations: ownEdit.of(true),
  })
  followSelection(view)
}
