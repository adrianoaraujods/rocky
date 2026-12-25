// jsdom has no DragEvent (jsdom/jsdom#1568), so testing-library builds drag
// events as plain Events, which drop the pointer coordinates. A minimal
// DragEvent — a MouseEvent carrying a dataTransfer — keeps them, so drop
// handlers can read where the pointer is (issue #83).

if (typeof window !== "undefined" && !("DragEvent" in window)) {
  class DragEvent extends MouseEvent {
    declare dataTransfer: DataTransfer | null

    constructor(type: string, init: DragEventInit = {}) {
      super(type, init)
      this.dataTransfer = init.dataTransfer ?? null
    }
  }
  Object.defineProperty(window, "DragEvent", {
    value: DragEvent,
    writable: true,
    configurable: true,
  })
}
