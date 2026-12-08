# Rocky

A note-taking and knowledge-base IDE with markdown/MDX support, extensions, and LSP integration.

## Prerequisites

- [Node.js](https://nodejs.org/) >= 20
- [pnpm](https://pnpm.io/) >= 10

```sh
corepack enable pnpm
```

## Setup

```sh
pnpm install
```

## Development

Start Vite dev server with Electron window and HMR:

```sh
pnpm dev
```

## Build

Compile TypeScript and bundle assets:

```sh
pnpm build
```

## Package

Build and package into a distributable AppImage:

```sh
pnpm package
```

Output is written to `release/Rocky-*.AppImage`.

## Test

Run tests (Vitest):

```sh
pnpm test
```

Watch mode:

```sh
pnpm test:watch
```

## Type-Check

```sh
pnpm typecheck
```

## Lint & Format

Check all files with Biome:

```sh
pnpm lint
```

Auto-fix safe issues:

```sh
pnpm lint:fix
```

Format all files:

```sh
pnpm format
```

## Tech Stack

| Layer | Choice |
|---|---|
| Runtime | Electron + Node.js |
| UI | React 19, TypeScript 6 |
| Build | Vite, vite-plugin-electron |
| Styling | Tailwind CSS, shadcn/ui |
| State | Zustand |
| Toast | Sonner |
| Testing | Vitest, jsdom, Testing Library |

## License

MIT
