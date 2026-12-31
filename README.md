# Rocky

Local-first knowledge base written in **Typst**: Trilium Notes' structure (free-form
tree, clones, attributes) over plain `.typ` files in a folder you own, with
Typbase-style live preview. Built on Tauri for desktop and mobile.

**Status: restarting (December 2026).** The project was re-planned around Tauri and
Typst notes ([ADR-0013](docs/adr/0013-restart-tauri-and-typst-notes.md)). No product
code yet. Earlier plans (a Markdown web app, then a Rust/GPUI desktop app) are kept in
[docs/archive/](docs/archive/README.md).

## Documentation

- [CONTEXT.md](CONTEXT.md): domain glossary
- [docs/styling.md](docs/styling.md): CSS snippets, note classes and the stable token API
- [docs/template-scripts.md](docs/template-scripts.md): scripts for templates, and the API they can call
- [apps/server/README.md](apps/server/README.md): self-hosting, including HTTPS reverse proxies
- [docs/adr/](docs/adr/): architecture decision records
- [docs/research/](docs/research/): research reports
- [docs/archive/](docs/archive/README.md): earlier eras and their decisions
- [docs/agents/](docs/agents/): how agents work in this repo

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Contributions accept the
[Developer Certificate of Origin](CONTRIBUTING.md#signing-off-work-dco): contributors
sign off each commit with `git commit -s`.

## License

[GNU Affero GPL v3.0 or later](./LICENSE). See
[CONTRIBUTING.md](CONTRIBUTING.md#license) for the reasoning.
