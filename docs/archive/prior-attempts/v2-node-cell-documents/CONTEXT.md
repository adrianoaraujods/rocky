# Rocky

A web-first, self-hosted document system for composing, rendering, and executing content. Markdown and live React components render side by side with runnable code and structured data. Runs as a local web app today; desktop and mobile clients are planned.

## Language

**Rocky**:
The application itself. A web-first document system (a self-contained web app today) for composing, rendering, and executing content. Not a fork of Obsidian.
_Avoid_: Notebook, Jupyter clone, IDE

**Node**:
A document unit in Rocky's custom file format. Contains metadata and references to one or more cells. Nodes can contain other nodes.
_Avoid_: Document, page, block

**Cell**:
A reference (pointer) to a single piece of content — a markdown file, a React component file, a script, or a data file. Cells do not store content inline; they point to external files.
_Avoid_: Snippet, block, chunk

**Component**:
A React component rendered live among a node's cells. A component connects to other files in the vault through the Vault API and re-renders when what it reads changes. The main way Rocky differs from plain markdown editors.
_Avoid_: Widget, plugin (a plugin is made of components, it is not one)

**Vault**:
The root directory of a user's Rocky workspace. All node files, cell files, and assets live inside a vault.
_Avoid_: Project, workspace, folder

## Domain

**Node File**:
A JSON file that stores node data — an array of cell references and nested node references. Uses a TBD file extension.
_Avoid_: .rock (conflicts with Rockstar, ROCK, LuaRocks)

**Clone**:
A node referenced from two or more parents. A clone is not a copy — the node keeps one identity and appears in several places in the hierarchy.
_Avoid_: Symlink, copy, duplicate

**Vault API**:
The interface a component uses to connect with other files: reading and subscribing to cells, nodes, and assets in the vault, and querying relationships between them.
_Avoid_: Plugin API (plugins distribute components; the API connects components to the vault)

**Rendering**:
Presenting a cell's referenced content in a node. Markdown compiles to HTML; a component mounts and runs live, re-rendering as what it reads changes.
_Avoid_: Compile (for components), hydrate

**Execution**:
The process of running a cell's referenced content. Rocky spawns a terminal process using the Bun runtime. Triggered manually by the user.
_Avoid_: Compile, build, transpile

**Styling**:
The visual presentation of a node's rendered cells. Supports inline CSS, CSS classes referencing global stylesheets, CSS snippets, and optionally Tailwind CSS.
_Avoid_: Theme, skin
