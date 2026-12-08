# Cells are pointers, not inline content

Cells in Rocky do not store content directly. Instead, they reference external files (e.g. `./main.ts`, `./readme.md`). This was a deliberate choice to keep the node document format small and to let cell files be used independently of Rocky.

Trade-off: This introduces a sync concern — if a cell file is renamed or deleted, the node document must be checked. The alternative was embedding content inline (like Jupyter's `.ipynb` JSON), which avoids sync issues but makes the node files large and hard to edit outside the app.
