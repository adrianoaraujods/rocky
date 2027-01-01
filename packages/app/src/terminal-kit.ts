// What a terminal tab needs from xterm.js, in one module so the app loads it
// on demand: the web build never opens a terminal and never pays for xterm.
export { createTerminalController } from "./terminal-controller.ts"
export type {
  MovedTerminal,
  TerminalController,
} from "./terminal-controller.ts"
export { TerminalTab } from "./terminal-tab.tsx"
