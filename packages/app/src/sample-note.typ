= Welcome to Rocky

Rocky keeps your notes as plain *Typst* files. Every block of this note is
compiled by Typst and shown as a rendered frame.

== What a note can hold

- Lists, *strong* and _emphasised_ text, and `inline code`.
- Numbered headings, references and `set`/`show` rules work across blocks.
- Maths, inline like $a^2 + b^2 = c^2$ or as a block:

$ integral_0^infinity e^(-x^2) dif x = sqrt(pi) / 2 $

#table(
  columns: 3,
  [*Milestone*], [*Scope*], [*Status*],
  [M0], [Skeleton], [In progress],
  [M1], [Vault], [Planned],
)

```typst
#let greet(name) = [Hello, #name!]
#greet("Rocky")
```

== Packages

Notes can import packages from Typst Universe. Rocky downloads one the first
time a note uses it and keeps it for next time.

#import "@preview/showybox:2.0.4": showybox

#showybox(title: [A box from `@preview/showybox`])[
  This box is drawn by a package, not by Rocky.
]

#quote(block: true, attribution: [Rocky's spec])[
  Notes are plain Typst files that stay yours even if the app disappears.
]

== Links

Links between notes are plain Typst links without a scheme:
#link("Ideas")[this chip is a note link], and a destination with a URL
scheme — #link("https://typst.app")[like this one] — stays an ordinary
external link.
