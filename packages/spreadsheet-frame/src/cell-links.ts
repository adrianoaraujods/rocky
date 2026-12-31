/**
 * Links of cells in the editor: how they look, following them, and making,
 * changing and removing them with Rocky's link picker. What a link is in each
 * kind of file is in `links.ts`.
 */
import {
  AFTER_CELL_EDIT,
  BEFORE_CELL_EDIT,
  ContextMenuGroup,
  ContextMenuPosition,
  FontCache,
  HoverManagerService,
  type IFontCacheItem,
  IEditorService,
  ILayoutService,
  IMenuManagerService,
  INTERCEPTOR_POINT,
  IRenderManagerService,
  type ISheetClipboardHook,
  ISheetClipboardService,
  type ISheetLocation,
  MenuItemType,
  PREDEFINED_HOOK_NAME_PASTE,
  SetRangeValuesCommand,
  SetRangeValuesMutation,
  SetRangeValuesUndoMutationFactory,
  SheetInterceptorService,
  SheetSkeletonManagerService,
  type SpreadsheetSkeleton,
  getDocsSkeletonPageSize,
} from "@univerjs/preset-sheets-core"
import {
  BooleanNumber,
  CommandType,
  DOCS_NORMAL_EDITOR_UNIT_ID_KEY,
  HorizontalAlign,
  ICommandService,
  type FUniver,
  type ICellData,
  type IPosition,
  IUniverInstanceService,
  type Injector,
  ObjectMatrix,
  TextDecoration,
  VerticalAlign,
  type Workbook,
  WrapStrategy,
  invertColorByMatrix,
} from "@univerjs/presets"
import { Observable } from "rxjs"

import type { FileKind } from "./file.ts"
import { readPlace } from "./sheet-range.ts"
import {
  addressLink,
  csvLinkIn,
  hyperlinkTo,
  leadsTo,
  typedBrackets,
  wikilinkTo,
  withoutLink,
} from "./links.ts"
import { customWithLink, linkIn, textOf } from "./univer-data.ts"

/** Where a cell is. */
type Place = { subUnitId: string; row: number; col: number }

/** What a cell shows of its link: where it leads, and other text than its own. */
type Shown = { link?: string; place?: string; text?: string }

/** Pointers move this much in a press that is still a click. */
const CLICK_SLOP = 4

/** How far from a link's text a press still counts. */
const TEXT_SLOP = 3

/** Where Ctrl is the system's in a text, and shortcuts are pressed with Cmd. */
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)

const OPEN = "rocky.command.open-cell-link"
const EDIT = "rocky.command.edit-cell-link"
const REMOVE = "rocky.command.remove-cell-link"

export type CellLinksOptions = {
  injector: Injector
  univerAPI: FUniver
  kind: FileKind
  colors: RockyColors
  /** Tells the user what did not work. */
  say(message: string): void
}

/** Sets the links of cells up; what it returns takes new colours. */
export function installCellLinks({
  injector,
  univerAPI,
  kind,
  colors: initialColors,
  say,
}: CellLinksOptions): (colors: RockyColors) => void {
  const interceptors = injector.get(SheetInterceptorService)
  let colors = initialColors

  const complain = (doing: string) => (cause: unknown) =>
    say(`${doing}: ${cause instanceof Error ? cause.message : String(cause)}`)

  /** The link of a cell as the user sees it; nothing for a cell without one. */
  function shownIn(cell: ICellData | undefined): Shown | undefined {
    if (!cell) return undefined
    if (kind === "csv") {
      const found = hasFormula(cell) ? undefined : csvLinkIn(textOf(cell))
      return found && { link: found.link, text: found.shown }
    }
    const link = cell.custom?.link ? linkIn(cell) : undefined
    return link && { ...leadsTo(link.to) }
  }

  const sheetOf = (id: string) =>
    univerAPI.getActiveWorkbook()?.getSheetBySheetId(id)
  const rawCell = ({ subUnitId, row, col }: Place): ICellData | undefined =>
    sheetOf(subUnitId)?.getSheet().getCellRaw(row, col) || undefined
  const activePlace = (): Place | undefined => {
    const sheet = univerAPI.getActiveWorkbook()?.getActiveSheet()
    const range = sheet?.getActiveCell()
    if (!sheet || !range) return undefined
    return {
      subUnitId: sheet.getSheetId(),
      row: range.getRow(),
      col: range.getColumn(),
    }
  }

  // What links lead to, asked for once they are drawn, many at a time.
  const states = new Map<string, RockyLinkState | null>()
  const asked = new Set<string>()
  const unasked = new Set<string>()
  let round = 0
  const redraw = () =>
    univerAPI.getActiveWorkbook()?.getActiveSheet().refreshCanvas()
  function ask(links: string[]) {
    const current = round
    void window.rocky.links.states(links).then(
      (found) => {
        // The vault changed since: these are asked for again.
        if (current !== round) return
        for (const [index, link] of links.entries())
          states.set(link, found[index] ?? null)
        redraw()
      },
      // Links are then not marked; a file without a vault has no answers.
      () => {},
    )
  }
  window.rocky.on("vault", () => {
    round += 1
    if (asked.size > 0) ask([...asked])
  })
  function stateOf({ link }: Shown): RockyLinkState {
    if (link === undefined) return "resolved"
    if (!asked.has(link)) {
      asked.add(link)
      if (unasked.size === 0)
        setTimeout(() => {
          ask([...unasked])
          unasked.clear()
        }, 50)
      unasked.add(link)
    }
    return states.get(link) ?? "resolved"
  }

  const shownSkeleton = () => {
    const workbook = univerAPI.getActiveWorkbook()
    return (
      workbook &&
      injector
        .get(IRenderManagerService)
        .getRenderUnitById(workbook.getId())
        ?.with(SheetSkeletonManagerService)
        .getCurrentParam()?.skeleton
    )
  }

  // Univer forgets where the texts are until it draws again. Lines under them
  // move none, so what the pointer is on is still told by the last drawing.
  let lastDrawn:
    | { skeleton: SpreadsheetSkeleton; fonts: ObjectMatrix<IFontCacheItem> }
    | undefined

  /** The link whose text the pointer is on. */
  let hovered: Place | undefined
  function hover(place: Place | undefined) {
    if (isSamePlace(place, hovered)) return
    hovered = place
    if (place) document.documentElement.dataset.onLink = ""
    else delete document.documentElement.dataset.onLink
    const skeleton = shownSkeleton()
    const fonts = skeleton?.stylesCache.fontMatrix
    if (skeleton && fonts && fonts.getLength() > 0)
      lastDrawn = { skeleton, fonts }
    redraw()
  }

  /** The line under a link, as notes have it; nothing leaves the cell's own. */
  function lineUnder(
    state: RockyLinkState,
    location: ISheetLocation,
    own: ICellData | undefined,
  ) {
    if (state === "resolved" && !isSamePlace(hovered, location)) return {}
    const { worksheet, row, col } = location
    // One the workbook has is the user's, and says more than ours.
    if (worksheet.getComposedCellStyleByCellData(row, col, own).ul?.s) return {}
    return {
      ul: {
        s: BooleanNumber.TRUE,
        ...(state === "resolved" ? {} : { t: TextDecoration.DASH }),
      },
    }
  }

  interceptors.intercept(INTERCEPTOR_POINT.CELL_CONTENT, {
    id: "rocky-cell-links",
    // Before the number formats, not all of which let others follow.
    priority: 100,
    displayOnly: true,
    handler(cell, location, next) {
      const shown = shownIn(location.rawData || undefined)
      if (!shown) return next(cell)
      const state = stateOf(shown)
      const rgb = drawn(colors.linkColors[state], colors.theme)
      return next({
        ...cell,
        ...(shown.text === undefined ? {} : { v: shown.text, t: 1, p: null }),
        interceptorStyle: {
          ...cell?.interceptorStyle,
          ...(rgb ? { cl: { rgb } } : {}),
          ...lineUnder(state, location, location.rawData || undefined),
        },
      })
    },
  })

  interceptors.writeCellInterceptor.intercept(BEFORE_CELL_EDIT, {
    priority: 1000,
    handler(cell, { origin }, next) {
      if (!cell || !origin || !shownIn(origin)) return next(cell)
      // The cell itself is edited, not what its link shows and looks like.
      const { interceptorStyle: _style, ...own } = cell
      return next(
        kind === "csv" ? { ...own, v: origin.v, t: origin.t, p: null } : own,
      )
    },
  })
  interceptors.writeCellInterceptor.intercept(AFTER_CELL_EDIT, {
    // Before Univer's own, not all of which let others follow.
    priority: 1000,
    handler(cell, _location, next) {
      const isEmpty = cell && !hasFormula(cell) && textOf(cell) === ""
      return next(
        isEmpty && cell.custom?.link
          ? { ...cell, custom: customWithLink(cell, undefined) }
          : cell,
      )
    },
  })

  /** Changes a cell, as one step to undo. */
  function change(place: Place, value: ICellData) {
    const { subUnitId, row, col } = place
    const workbook = univerAPI.getActiveWorkbook()
    if (!workbook || !sheetOf(subUnitId))
      throw new Error("its sheet is not there any more")
    // Univer takes a formula that is not named for one that was replaced.
    const { f, si } = "f" in value ? value : (rawCell(place) ?? {})
    const isDone = univerAPI.syncExecuteCommand(SetRangeValuesCommand.id, {
      unitId: workbook.getId(),
      subUnitId,
      range: { startRow: row, endRow: row, startColumn: col, endColumn: col },
      value: { ...value, f, si },
    })
    if (!isDone) throw new Error("the cell could not be changed")
  }

  function linkTo(place: Place, picked: RockyPickedLink, isNew: boolean) {
    // What follows it in a link is a heading.
    if (picked.path.includes("#")) {
      say("A link cannot lead to a file or folder with # in its name.")
      return
    }
    const cell = rawCell(place) ?? {}
    const text = isNew ? "" : textOf(cell)
    if (kind === "csv") {
      const linked = wikilinkTo(picked, text)
      if (linked === undefined)
        say("A link in a .csv file cannot have [, ] or | in its name.")
      else change(place, plainText(linked))
      return
    }
    const isText = isNew || (text.trim() === "" && !hasFormula(cell))
    const content = isText ? plainText(picked.name) : {}
    const link = { to: hyperlinkTo(picked) }
    change(place, {
      ...content,
      custom: customWithLink({ ...cell, ...content }, link),
    })
  }

  /**
   * Links a cell to what the user picks, once `edited`, the end of an edit of
   * the cell. That gives true when the link is all the cell is to have.
   */
  async function pickFor(place: Place, edited: Promise<boolean>) {
    let isNew = false
    const canLink = async () => {
      isNew = await edited
      const before = rawCell(place)
      if (kind !== "csv" || isNew || !before || !hasFormula(before)) return true
      say("A formula cannot be a link in a .csv file.")
      return false
    }
    // The page has the focus back before it hears what was picked, and the keys
    // pressed from then on are the sheet's.
    let hasFocus = false
    const focus = () => {
      if (!hasFocus) injector.get(ILayoutService).focus()
      hasFocus = true
    }
    window.addEventListener("focus", focus)
    try {
      const picked = await window.rocky.links.pick(canLink())
      if (picked) linkTo(place, picked, isNew)
      focus()
    } finally {
      window.removeEventListener("focus", focus)
    }
  }
  const linkCell = (place: Place, edited = Promise.resolve(false)) =>
    void pickFor(place, edited).catch(complain("The link could not be made"))

  function removeLink(place: Place) {
    const cell = rawCell(place)
    if (!cell) return
    try {
      change(
        place,
        kind === "csv"
          ? plainText(withoutLink(textOf(cell)))
          : { custom: customWithLink(cell, undefined) },
      )
    } catch (cause) {
      complain("The link could not be removed")(cause)
    }
  }

  function follow(
    place: Place,
    { beside, x, y }: { beside: boolean; x: number; y: number },
  ) {
    const shown = shownIn(rawCell(place))
    if (!shown) return
    if (shown.link !== undefined) {
      window.parent.postMessage(
        {
          rocky: 1,
          event: "link.open",
          link: shown.link,
          beside,
          system: false,
          x,
          y,
        },
        "*",
      )
    } else if (shown.place === undefined) {
      say("Rocky does not open links of this kind.")
    } else {
      const problem = goTo(univerAPI, shown.place, "active")
      if (problem) say(problem)
    }
  }

  // Typing `[[`, or pressing Ctrl+K.
  let typed = ""
  univerAPI.addEvent(univerAPI.Event.SheetEditStarted, () => {
    const place = activePlace()
    typed = textOf((place && rawCell(place)) ?? {})
  })
  univerAPI.addEvent(
    univerAPI.Event.SheetEditChanging,
    ({ worksheet, row, column, value }) => {
      const now = value.toPlainText().replace(/\r?\n$/, "")
      const at = typedBrackets(typed, now)
      typed = now
      if (at === undefined) return
      const rest = (now.slice(0, at) + now.slice(at + 2)).trim()
      const place = { subUnitId: worksheet.getSheetId(), row, col: column }
      // Not while Univer is still at the change.
      const changed = new Promise((done) => setTimeout(done))
      linkCell(
        place,
        changed.then(() => endEditing(place, rest)),
      )
    },
  )

  /**
   * Ends the edit in which `[[` was typed, with `rest` as the cell's text; true
   * when there is none, and the link is all that was typed.
   */
  async function endEditing(place: Place, rest: string): Promise<boolean> {
    const workbook = univerAPI.getActiveWorkbook()
    if (rest === "" || rest === textOf(rawCell(place) ?? {})) {
      await workbook?.abortEditingAsync()
      return rest === ""
    }
    injector
      .get(IEditorService)
      .getEditor(DOCS_NORMAL_EDITOR_UNIT_ID_KEY)
      ?.replaceText(rest)
    await commit(place)
    return false
  }

  /** Ends an edit as Enter does, but in the cell. */
  async function commit({ subUnitId, row, col }: Place) {
    await univerAPI.getActiveWorkbook()?.endEditingAsync(true)
    sheetOf(subUnitId)?.getRange(row, col).activate()
  }

  window.addEventListener(
    "keydown",
    (event) => {
      const isShortcut =
        (IS_MAC
          ? event.metaKey && !event.ctrlKey
          : event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      const place = isShortcut ? activePlace() : undefined
      if (!place) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) return
      const workbook = univerAPI.getActiveWorkbook()
      if (!workbook?.isCellEditing()) return linkCell(place)
      // What is typed so far is the text of the link.
      linkCell(
        place,
        commit(place).then(() => false),
      )
    },
    true,
  )

  // Pressing a link's text follows it; the rest of the cell selects it.
  const textBox = (place: Place) => {
    const skeleton = shownSkeleton()
    const font =
      skeleton?.getFont(place.row, place.col) ??
      (lastDrawn?.skeleton === skeleton
        ? lastDrawn?.fonts.getValue(place.row, place.col)
        : undefined)
    if (!skeleton || !font) return undefined
    const { startX, endX } = skeleton.getCellWithCoordByIndex(
      place.row,
      place.col,
    ).mergeInfo
    return { font, width: endX - startX }
  }
  const isOnText = (place: Place, box: IPosition, x: number, y: number) => {
    if (!shownIn(rawCell(place))) return false
    const text = textBox(place)
    return text !== undefined && isInText(text, box, x, y)
  }

  let pointer = { x: 0, y: 0 }
  let press: PointerEvent | undefined
  let release: PointerEvent | undefined
  let wasEditing = false
  window.addEventListener(
    "pointerdown",
    (event) => {
      press = isOnSheet(event) ? event : undefined
      wasEditing = univerAPI.getActiveWorkbook()?.isCellEditing() ?? false
    },
    true,
  )
  window.addEventListener("pointerup", (event) => (release = event), true)
  window.addEventListener(
    "pointermove",
    (event) => (pointer = { x: event.offsetX, y: event.offsetY }),
    true,
  )
  const pointed = injector.get(HoverManagerService)
  pointed.currentClickedCell$.subscribe((clicked) => {
    const [down, up] = [press, release]
    press = undefined
    if (!down || !up || wasEditing || down.button > 1 || up.shiftKey) return
    if (
      Math.hypot(up.clientX - down.clientX, up.clientY - down.clientY) >
      CLICK_SLOP
    )
      return
    // Whose text it is, which may go on into the next cells; Univer's types
    // leave it out.
    const { overflowLocation = clicked.location } = clicked as {
      overflowLocation?: Place
    }
    const place = placeOf(overflowLocation)
    if (!isOnText(place, clicked.position, up.offsetX, up.offsetY)) return
    follow(place, {
      beside: up.ctrlKey || up.metaKey || down.button === 1,
      x: up.clientX,
      y: up.clientY,
    })
  })
  // Univer takes only the main button for a click on a cell.
  window.addEventListener("auxclick", (event) => {
    const unitId = univerAPI.getActiveWorkbook()?.getId()
    if (event.button !== 1 || !press || unitId === undefined) return
    event.preventDefault()
    pointed.triggerClick(unitId, event.offsetX, event.offsetY)
  })
  let position: IPosition | undefined
  pointed.currentPosition$.subscribe((cell) => {
    position = cell?.position
    if (!cell) hover(undefined)
  })
  pointed.currentRichTextNoDistinct$.subscribe((cell) => {
    const place = cell && placeOf(cell)
    const isOnLink =
      place && position && isOnText(place, position, pointer.x, pointer.y)
    hover(isOnLink ? place : undefined)
  })
  document.documentElement.addEventListener("pointerleave", () =>
    hover(undefined),
  )

  // The menu of a cell.
  const commands = injector.get(ICommandService)
  const atActive = (run: (place: Place) => void) => () => {
    const place = activePlace()
    if (place) run(place)
    return place !== undefined
  }
  commands.registerCommand({
    id: OPEN,
    type: CommandType.COMMAND,
    handler: atActive((place) => {
      const { clientX: x = 0, clientY: y = 0 } = release ?? {}
      follow(place, { beside: false, x, y })
    }),
  })
  commands.registerCommand({
    id: EDIT,
    type: CommandType.COMMAND,
    handler: atActive((place) => linkCell(place)),
  })
  commands.registerCommand({
    id: REMOVE,
    type: CommandType.COMMAND,
    handler: atActive(removeLink),
  })
  const isLinked = (canRemove = false) => {
    const place = activePlace()
    const cell = place && rawCell(place)
    if (!cell || !shownIn(cell)) return false
    // An address in a `.csv` file is a link for as long as it is there.
    return !(canRemove && kind === "csv" && addressLink(textOf(cell)))
  }
  injector.get(IMenuManagerService).mergeMenu({
    [ContextMenuPosition.MAIN_AREA]: {
      [ContextMenuGroup.OTHERS]: {
        [OPEN]: item(OPEN, "Open link", () => isLinked()),
        [EDIT]: item(EDIT, "Link to a note or file…", () => true),
        [REMOVE]: item(REMOVE, "Remove link", () => isLinked(true)),
      },
    },
  })

  if (kind === "xlsx")
    injector.get(ISheetClipboardService).addClipboardHook(pasteLinks(injector))

  return (next) => {
    colors = next
    redraw()
  }
}

/** A cell whose content is the text `v`. */
const plainText = (v: string): ICellData => ({
  v,
  t: 1,
  f: null,
  si: null,
  p: null,
})

const isOnSheet = ({ target }: Event) => target instanceof HTMLCanvasElement

/** An entry of the menu of a cell, there when `isShown` says so. */
export const item = (id: string, title: string, isShown: () => boolean) => ({
  order: 0,
  menuItemFactory: () => ({
    id,
    type: MenuItemType.BUTTON as const,
    title,
    // Each time the menu opens.
    hidden$: new Observable<boolean>((subscriber) =>
      subscriber.next(!isShown()),
    ),
  }),
})

/** One filled down from another cell has its formula there. */
const hasFormula = (cell: ICellData) => Boolean(cell.f || cell.si)

const isSamePlace = (one: Place | undefined, other: Place | undefined) =>
  one?.subUnitId === other?.subUnitId &&
  one?.row === other?.row &&
  one?.col === other?.col

const placeOf = ({
  subUnitId,
  row,
  col,
}: {
  subUnitId: string
  row: number
  col: number
}): Place => ({ subUnitId, row, col })

/**
 * The colour to give Univer for it to draw `color`: on a dark sheet it inverts
 * the ones it is given.
 */
function drawn(color: string | undefined, theme: RockyTheme) {
  if (!color || theme !== "dark") return color
  const channel = (at: number) => Number.parseInt(color.slice(at, at + 2), 16)
  const inverted = invertColorByMatrix([channel(1), channel(3), channel(5)])
  return `#${inverted
    .map((value) =>
      Math.min(255, Math.max(0, Math.round(value)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`
}

/** Whether a point is on the text of a cell, which is drawn in `box`. */
function isInText(
  { font, width }: { font: IFontCacheItem; width: number },
  box: IPosition,
  x: number,
  y: number,
): boolean {
  // Turned text is not looked for.
  if (font.vertexAngle || font.centerAngle) return true
  const scale = (box.endX - box.startX) / width
  const size = font.documentSkeleton
    ? getDocsSkeletonPageSize(font.documentSkeleton)
    : measured(font)
  if (!size) return false
  const isWrapped = font.wrapStrategy === WrapStrategy.WRAP
  const [across, down] = [
    isWrapped ? box.endX - box.startX : size.width * scale,
    size.height * scale,
  ]
  const align = font.resolvedHorizontalAlign ?? font.horizontalAlign
  const left = {
    [HorizontalAlign.RIGHT]: box.endX - across,
    [HorizontalAlign.CENTER]: (box.startX + box.endX - across) / 2,
  }[align as number]
  const top = {
    [VerticalAlign.TOP]: box.startY,
    [VerticalAlign.MIDDLE]: (box.startY + box.endY - down) / 2,
  }[font.verticalAlign as number]
  const [startX, startY] = [left ?? box.startX, top ?? box.endY - down]
  return (
    x >= startX - TEXT_SLOP &&
    x <= startX + across + TEXT_SLOP &&
    y >= startY - TEXT_SLOP &&
    y <= startY + down + TEXT_SLOP
  )
}

function measured({ displayText, fontString }: IFontCacheItem) {
  if (!displayText) return undefined
  const { width, fontBoundingBoxAscent, fontBoundingBoxDescent } =
    FontCache.getMeasureText(displayText, fontString)
  return { width, height: fontBoundingBoxAscent + fontBoundingBoxDescent }
}

/**
 * Shows a place in the workbook: a sheet range, or a name for one. Without a
 * sheet, its cells are those of the `usual` one. Returns why it could not.
 */
export function goTo(
  univerAPI: FUniver,
  place: string,
  usual: "active" | "first",
): string | undefined {
  const problem = `“${place}” is not in this workbook.`
  const workbook = univerAPI.getActiveWorkbook()
  if (!workbook) return problem
  const sheets = workbook.getSheets()
  const names = sheets.map((sheet) => sheet.getSheetName())
  const named = workbook.getDefinedName(place)?.getFormulaOrRefString()
  const range = readPlace(place, names, named, usual === "active")
  if (range.missing) return problem
  const { cells } = range
  const sheet =
    range.sheet !== undefined
      ? sheets[range.sheet]
      : usual === "active"
        ? workbook.getActiveSheet()
        : sheets.find((one) => !one.isSheetHidden())
  if (!sheet) return problem
  if (sheet.isSheetHidden())
    return `The sheet “${sheet.getSheetName()}” is hidden.`
  workbook.setActiveSheet(sheet)
  if (!cells) return undefined
  const [rows, columns] = [sheet.getMaxRows(), sheet.getMaxColumns()]
  // The editor's sheet ends somewhat after its content.
  if (cells.startRow >= rows || cells.startColumn >= columns) return problem
  const shown = sheet.getRange(
    cells.startRow,
    cells.startColumn,
    Math.min(cells.endRow, rows - 1) - cells.startRow + 1,
    Math.min(cells.endColumn, columns - 1) - cells.startColumn + 1,
  )
  shown.activate()
  const [row, column] = [cells.startRow, cells.startColumn]
  const seen = sheet.getVisibleRange()
  const isSeen =
    seen &&
    row >= seen.startRow &&
    row < seen.endRow &&
    column >= seen.startColumn &&
    column < seen.endColumn
  if (!isSeen) sheet.scrollToCell(row, column)
  return undefined
}

/** The ways to paste that make a cell what the copied one is. */
const WHOLE_CELL = new Set<string>([
  PREDEFINED_HOOK_NAME_PASTE.DEFAULT_PASTE,
  PREDEFINED_HOOK_NAME_PASTE.SPECIAL_PASTE_BESIDES_BORDER,
])

/**
 * Has a pasted cell link to where the copied one does. Univer copies all of a
 * cell but what is kept with it, and moves that too when the cell is cut.
 */
const pasteLinks = (injector: Injector): ISheetClipboardHook => ({
  id: "rocky-cell-links",
  onPasteCells(from, { unitId, subUnitId, range }, data, payload) {
    const nothing = { redos: [], undos: [] }
    const { copyType, pasteType } = payload
    if (!from || copyType === "CUT" || !WHOLE_CELL.has(pasteType))
      return nothing
    const sheet = injector
      .get(IUniverInstanceService)
      .getUnit<Workbook>(unitId)
      ?.getSheetBySheetId(subUnitId)
    if (!sheet) return nothing
    const pasted = new ObjectMatrix<ICellData>()
    data.forValue((row, column, copied) => {
      const [toRow, toColumn] = [range.rows[row], range.cols[column]]
      if (toRow === undefined || toColumn === undefined) return
      const target = sheet.getCellRaw(toRow, toColumn)
      const link = copied.custom?.link
      if (!link && !target?.custom?.link) return
      const { link: _link, linkText: _text, ...rest } = target?.custom ?? {}
      const custom = link
        ? { ...rest, link, linkText: copied.custom?.linkText }
        : rest
      pasted.setValue(toRow, toColumn, {
        custom: Object.keys(custom).length > 0 ? custom : null,
      })
    })
    if (pasted.getLength() === 0) return nothing
    const { id } = SetRangeValuesMutation
    const params = { unitId, subUnitId, cellValue: pasted.getMatrix() }
    const undo = injector.invoke(SetRangeValuesUndoMutationFactory, params)
    return { redos: [{ id, params }], undos: [{ id, params: undo }] }
  },
})
