# Styling API

Rocky's stable styling API is the set of CSS custom properties and the note/frame selectors below. These names are additive: an update may add tokens, but will not rename or remove a documented one without a deliberate compatibility change. Default values may change with the app theme.

## CSS snippets

Put top-level `.css` files in the vault's `.rocky/snippets/` folder. Enable them in **Workspace settings → CSS snippets**, or record the enabled filenames in `.rocky/settings.json`:

```json
{
  "snippets": ["accent.css", "wide.css"]
}
```

Enabled snippets are read in filename order and injected as unlayered `<style data-rocky-snippet="…">` elements at the end of `document.head`, after the app's layered Tailwind CSS. At equal specificity they therefore override app styles without `!important`. Toggling a snippet adds or removes its style immediately. Other files and nested folders are not snippets. Enabled snippets also style a Markdown note exported to PDF, which is in an element of class `rocky-page` and always has the light theme.

For example, `.rocky/snippets/accent.css` can contain:

```css
:root {
  --primary: oklch(0.55 0.2 290);
  --spacing: 0.25rem;
}

[data-note-editor] {
  --typst-color-accent: var(--primary);
}

/* The box around a rendered frame, not the SVG's typesetting. */
[data-note-editor] [data-typst-frame] {
  border: 1px solid var(--typst-color-border);
  border-radius: var(--typst-radius-sm);
  padding: var(--typst-space-2);
}
```

## Note classes

A note's reserved `cssclasses` property accepts one class name or a YAML list. The classes are applied to that note's `<article data-note-editor>` only while the note is shown:

```typst
/*---
cssclasses: [research, wide]
---*/
= Reading notes
```

A snippet can scope rules to that note:

```css
[data-note-editor].wide {
  max-width: 72rem;
}

[data-note-editor].research {
  --typst-color-accent: var(--blue);
}
```

## App tokens

Set these on `:root` for both themes, or under `:root` and `.dark` for separate values. These are the shadcn colour tokens used by Rocky's controls and surfaces:

| Group | Custom properties |
| --- | --- |
| Page and text | `--background`, `--foreground` |
| Ribbon and row of tabs | `--chrome` |
| Cards and popovers | `--card`, `--card-foreground`, `--popover`, `--popover-foreground` |
| Actions | `--primary`, `--primary-foreground`, `--secondary`, `--secondary-foreground`, `--accent`, `--accent-foreground`, `--destructive` |
| Quiet surfaces | `--muted`, `--muted-foreground` |
| Borders and focus | `--border`, `--input`, `--ring` |
| Sidebar | `--sidebar`, `--sidebar-foreground`, `--sidebar-primary`, `--sidebar-primary-foreground`, `--sidebar-accent`, `--sidebar-accent-foreground`, `--sidebar-border`, `--sidebar-ring` |
| Charts | `--chart-1`, `--chart-2`, `--chart-3`, `--chart-4`, `--chart-5` |
| Hues and status | `--red`, `--orange`, `--yellow`, `--green`, `--cyan`, `--blue`, `--violet`, `--success`, `--warning`, `--info` |
| Spacing and shape | `--spacing` (Tailwind's base spacing unit), `--radius` (the base corner radius) |
| Type | `--font-sans`, `--font-heading` |

Tailwind's spacing utilities derive from `--spacing`. The app's radius utilities derive from `--radius`.

## Editor and frame tokens

The note view maps the `--typst-color-*` tokens to the app tokens. Snippets may override them globally or beneath `[data-note-editor]`. Rocky reads the resulting colours when configuring the Typst engine, and reconfigures it when enabled snippets or note classes change.

### Colour

| Purpose | Custom properties |
| --- | --- |
| Text | `--typst-color-text`, `--typst-color-text-secondary` |
| Surfaces | `--typst-color-surface`, `--typst-color-surface-2`, `--typst-color-surface-3` |
| Borders | `--typst-color-border`, `--typst-color-border-strong` |
| Accent | `--typst-color-accent`, `--typst-color-accent-soft`, `--typst-color-on-accent`, `--typst-color-focus-ring` |
| Success | `--typst-color-ok`, `--typst-color-ok-soft` |
| Warning | `--typst-color-warning`, `--typst-color-warning-soft` |
| Danger | `--typst-color-danger`, `--typst-color-danger-soft`, `--typst-color-on-danger` |
| Information | `--typst-color-info`, `--typst-color-info-soft` |
| Named hues | `--typst-color-red`, `--typst-color-orange`, `--typst-color-yellow`, `--typst-color-green`, `--typst-color-cyan`, `--typst-color-blue`, `--typst-color-violet` |
| Code surface | `--typst-color-code` |

### Spacing, shape and type

| Group | Custom properties |
| --- | --- |
| Spacing | `--typst-space-0-5`, `--typst-space-1`, `--typst-space-1-5`, `--typst-space-2`, `--typst-space-2-5`, `--typst-space-3`, `--typst-space-4`, `--typst-space-8` |
| Corner radii | `--typst-radius-xs`, `--typst-radius-sm`, `--typst-radius-md`, `--typst-radius-full` |
| Fonts | `--typst-font-text`, `--typst-font-mono`, `--typst-font-math`, `--typst-font-size`, `--typst-font-features` |
| Source text sizes | `--typst-text-xs`, `--typst-text-sm`, `--typst-text-md`, `--typst-text-lg` |
| Source leading | `--typst-leading-none`, `--typst-leading-tight`, `--typst-leading-normal` |
| Motion and stacking | `--typst-motion-fast`, `--typst-z-menu`, `--typst-z-tooltip` |

## Links

Links have the class `rocky-link`, in Markdown notes, in the properties of any note and around the links in a frame. One into the vault has `data-link-state`: `resolved`, `missing` or `ambiguous`. Their colour is `--primary` in Markdown notes and properties, and `--typst-color-accent` in Typst notes, `--destructive` or `--typst-color-danger` when missing, and `--warning` or `--typst-color-warning` when ambiguous. A link in the app's own pages takes the look from the same class (`packages/app/src/link.css`).

## Frame boundary

`[data-typst-frame]` (also `.typst-render`) is the stable selector for the box around a compiled frame. Style its background, border, radius, padding and margins through that box and the tokens above. Do not target elements inside its SVG: their structure and Typst's typesetting are not a CSS API. Typst remains responsible for layout and glyphs inside the frame; Rocky only supplies the documented theme colours to the engine.
