import type { EditorView } from "@codemirror/view"

type Shown = { panelId: string; path: string; view?: EditorView }

/**
 * The editors of the notes on screen, by the panel that shows each: two panels
 * may show the same note.
 */
export class OpenViews {
  readonly #shown = new Map<string, Shown>()

  /**
   * The panel shows the note at `path` in `view`; null once it no longer does.
   * `covered` is for one that is there but out of sight, behind its drawing.
   */
  report(
    panelId: string,
    path: string,
    view: EditorView | null,
    covered = false,
  ) {
    if (view) this.#shown.set(panelId, { panelId, path, view })
    else if (covered) this.#shown.set(panelId, { panelId, path })
    // Another note of the panel may have come before this one went.
    else if (this.#shown.get(panelId)?.path === path)
      this.#shown.delete(panelId)
  }

  /** The editor of the note at `path`: that in the panel `panelId`, if it shows it. */
  get(path: string, panelId?: string): EditorView | undefined {
    const own = panelId === undefined ? undefined : this.#shown.get(panelId)
    return own?.path === path && own.view ? own.view : this.all(path)[0]
  }

  /** Whether the panel has the note at `path` out of sight. */
  covered(path: string, panelId: string): boolean {
    const own = this.#shown.get(panelId)
    return own?.path === path && !own.view
  }

  /** The editors of the note at `path`, or of all. */
  all(path?: string): EditorView[] {
    return [...this.#shown.values()].flatMap((shown) =>
      shown.view && (path === undefined || shown.path === path)
        ? [shown.view]
        : [],
    )
  }

  paths(): string[] {
    return [
      ...new Set(
        [...this.#shown.values()].flatMap(({ path, view }) =>
          view ? [path] : [],
        ),
      ),
    ]
  }

  pathOf(view: EditorView): string | undefined {
    return [...this.#shown.values()].find((shown) => shown.view === view)?.path
  }
}
