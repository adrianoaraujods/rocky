# Scaffold + Window

## What to build

Initialize the Rocky project with pnpm, Vite, Electron, React, TypeScript, Tailwind CSS, shadcn/ui, Zustand, Sonner, and Vitest. The scaffold must produce a working Electron app that opens a window with a React root rendering the Rocky chrome shell (empty content area, placeholder for sidebar). The full dev loop must work: `pnpm dev` launches Electron with HMR, `pnpm build` produces a production bundle, and `pnpm test` runs Vitest.

This slice establishes all tooling decisions (ADR 0003 CodeMirror aside — that comes in issue 4), the Electron process model (main/renderer), the preload script pattern, and the project's build/test/lint workflows.

## Acceptance criteria

- [ ] `pnpm dev` starts Vite dev server + Electron window with HMR
- [ ] `pnpm build` produces a production bundle
- `pnpm test` runs Vitest and passes on a trivial smoke test
- Window opens with `nodeIntegration: true` and the preload script enabled
- React root mounts and renders a placeholder chrome shell (empty content area, sidebar region, status bar region)
- shadcn/ui `Button` component renders in the chrome shell
- Sonner toaster component is mounted and ready
- Zustand store is wired and accessible in React components
- Tailwind CSS classes are applied and visible
- `electron/main.ts` handles window creation, close, and basic IPC setup
- `electron/preload.ts` exposes a minimal `window.rockyAPI` via contextBridge (e.g., `getVersion()`)
- Gitignore is set up for `node_modules/`, `dist/`, `.rocky/`
- AppImage packaging script produces a runnable binary (`pnpm package`)

## Blocked by

None - can start immediately.
