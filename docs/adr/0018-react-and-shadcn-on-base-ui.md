---
status: accepted
---

# React and shadcn on Base UI

The UI is **React 19** with **shadcn** components built on **Base UI** (not Radix), styled with Tailwind v4 and checked by `@shadcn/lint` on Oxlint. One web UI runs in the browser and in Tauri on desktop and Android; there is no React Native app. We chose React over Vue even though Typbase is Vue (Nuxt + reka-ui, which shadcn-vue also uses). Agents know React best (agent-written code is a selection criterion), and Typbase's Vue UI is built around features we dropped (atproto, Loro, plugins), so it wasn't worth reusing. Base UI was the driver's choice over Radix, accepting that agents know Radix somewhat better.

## Considered Options

- **Vue 3 + shadcn-vue:** could have lifted much of Typbase's roughly 70 components directly.
- **React Native or Expo for mobile:** shadcn and CodeMirror don't run there, so the editor would need a webview anyway and the UI would be written twice.
- **Vercel's UI SDK (beta) as a primitive layer:** overlaps Base UI and would have meant two primitive systems. Dropped.

## Consequences

- The `app` and `ui` packages never import Tauri or browser storage.
- shadcn's CSS variables plus the editor's `--typst-*` variables are the public styling API for snippets. `@shadcn/lint` keeps components on theme tokens so snippets can restyle everything.
