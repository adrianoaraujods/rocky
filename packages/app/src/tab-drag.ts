// Rocky: dragging tabs between panels and splits (issue #83). The drag data
// type carries the dragged tab's id: the tab sets it on dragstart, the drop
// zones read it on drop. Drags without it — a tree item's path, selected
// text — are left to whoever handles those.

/** The drag data type carrying a dragged tab's id. */
export const ROCKY_DRAG_TAB_TYPE = "text/rocky-tab"

/** Whether a drag event carries a dragged tab (issue #83). */
export function isTabDrag(event: {
  dataTransfer: DataTransfer | null
}): boolean {
  return event.dataTransfer?.types.includes(ROCKY_DRAG_TAB_TYPE) ?? false
}
