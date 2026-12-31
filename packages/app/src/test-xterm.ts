// A stand-in for xterm.js in tests (jsdom has no layout or canvas). Used
// through `vi.mock("@xterm/xterm", ...)`; see terminal-controller.test.ts.

type Handler<T> = (value: T) => void

export class FakeTerminal {
  static instances: FakeTerminal[] = []

  cols: number
  rows: number
  options: Record<string, unknown>
  element: HTMLElement | undefined
  written: (string | Uint8Array)[] = []
  pasted: string[] = []
  selection = ""
  disposed = false
  focused = 0
  keyHandler: ((event: KeyboardEvent) => boolean) | undefined
  private dataHandlers: Handler<string>[] = []
  private resizeHandlers: Handler<{ cols: number; rows: number }>[] = []

  constructor(options: Record<string, unknown> = {}) {
    this.options = options
    this.cols = (options.cols as number | undefined) ?? 80
    this.rows = (options.rows as number | undefined) ?? 24
    FakeTerminal.instances.push(this)
  }

  loadAddon(addon: { activate?: (terminal: FakeTerminal) => void }) {
    addon.activate?.(this)
  }

  open(parent: HTMLElement) {
    this.element = document.createElement("div")
    this.element.className = "xterm"
    parent.append(this.element)
  }

  write(data: string | Uint8Array, done?: () => void) {
    if (data !== "") this.written.push(data)
    if (done) queueMicrotask(done)
  }

  /** Everything written, as text. */
  get text(): string {
    return this.written
      .map((chunk) =>
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      )
      .join("")
  }

  onData(handler: Handler<string>) {
    this.dataHandlers.push(handler)
    return { dispose() {} }
  }

  onResize(handler: Handler<{ cols: number; rows: number }>) {
    this.resizeHandlers.push(handler)
    return { dispose() {} }
  }

  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
    this.keyHandler = handler
  }

  hasSelection() {
    return this.selection !== ""
  }

  getSelection() {
    return this.selection
  }

  paste(text: string) {
    this.pasted.push(text)
    for (const handler of this.dataHandlers) handler(text)
  }

  focus() {
    this.focused += 1
  }

  dispose() {
    this.disposed = true
  }

  /** What typing `data` into the terminal does. */
  type(data: string) {
    for (const handler of this.dataHandlers) handler(data)
  }

  /** What the terminal does when its size changed. */
  resizeTo(cols: number, rows: number) {
    this.cols = cols
    this.rows = rows
    for (const handler of this.resizeHandlers) handler({ cols, rows })
  }
}

export class FakeFitAddon {
  static fits = 0
  static size: { cols: number; rows: number } | undefined

  private terminal: FakeTerminal | undefined

  activate(terminal: FakeTerminal) {
    this.terminal = terminal
  }

  fit() {
    FakeFitAddon.fits += 1
    const size = FakeFitAddon.size
    if (size && this.terminal) this.terminal.resizeTo(size.cols, size.rows)
  }
}

export class FakeSerializeAddon {
  private terminal: FakeTerminal | undefined

  activate(terminal: FakeTerminal) {
    this.terminal = terminal
  }

  serialize(): string {
    return this.terminal?.text ?? ""
  }
}
