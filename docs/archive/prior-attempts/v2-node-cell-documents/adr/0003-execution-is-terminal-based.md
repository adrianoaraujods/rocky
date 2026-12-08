# Execution is terminal-based with Bun runtime

Rocky executes cells by spawning a terminal process and running the cell's content through the Bun runtime. This keeps execution simple — no in-process sandboxing, no complex IPC.

Trade-off: Terminal-based execution means output goes to stdout/stderr. There's no structured output (like Jupyter's rich display system). The user gets what a terminal gives them. The alternative was an in-process execution model, which would be more powerful but much harder to build and debug.
