---
status: accepted
---

# JavaScript and TypeScript scripts run isolated inside Rocky, on every platform

Scripts as programs of the device (ADR-0042) work only on the desktop, but people use their templates on a phone as well, as Obsidian's Templater lets them. So a script in `.js` or `.ts` runs inside Rocky, in a Web Worker in a sandboxed frame of its own, on the desktop, Android and the web. It is a function that gets a `rocky` object and returns what other scripts print. Every other extension, `.mjs` included, stays a program of the device.

ADR-0042 turned this down because it is a second way of running scripts, with a second API. We accept that now: without it, templates with a script make nothing on a phone. The two are kept alike: the same input, questions, reading and output.

**The extension alone says which kind a script is**, so that a script means the same on every device. `.js` was run by Node before; a script that needs Node is renamed to `.mjs`.

**An isolated script needs no approval**, as it can only ask the user, read notes and return a result. The internet is the exception. A setting of the device, off by default, gives it to all of them without limits; while it is on, each script is approved on the device first, with the files it imports, as programs are.

## Considered Options

- **Keeping `.js` with Node on the desktop and isolated elsewhere:** the same file would work on one device and fail on another.
- **A frame without a worker:** on WebKit a frame shares the app's thread (ADR-0029), so a script in a loop would freeze the window and could not be stopped.
- **Code that runs in the app's page, as Templater's does:** it could reach everything the app can, tokens and the whole vault included.
- **Each script names the sites it needs:** safer, but the user prefers one setting.

## Consequences

- An isolated script has no disk, no programs and no packages. It can import other scripts of the vault by relative path.
- TypeScript's types are removed, not checked.
- That a worker can run in such a frame on WebKitGTK and Android has to be shown by a prototype first.
- On the web, sites that refuse requests from web pages stay out of reach. Elsewhere the app makes the requests itself.
