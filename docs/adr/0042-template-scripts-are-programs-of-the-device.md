---
status: accepted
---

# Template scripts are the device's own programs, with one local API

A template can have a script that works out values for it. Users want to write it in the language they know, so Rocky does not run the code itself: on the desktop it starts the program that the device has set for the script's extension (`node` for `.js` at first), gives it the new note's details as JSON on standard input, and reads JSON from its standard output. To ask the user something or read a note, every language uses the same small HTTP API on `127.0.0.1`. Templates without a script never run code, on any platform.

**Amended by [ADR-0047](0047-javascript-scripts-run-isolated-in-rocky.md):** scripts in `.js` and `.ts` are no longer programs. They run isolated inside Rocky, on every platform. What is here is about all others.

Such a program can do whatever the user can. Rocky does not try to limit it: the power is the user's, and so is the choice of what to run. Rocky only makes sure that it is a choice: the plugin is off by default, that each device sets its own commands, never the vault, and that a script is shown and approved on each device before it first runs and whenever it changes.

**The user's own commands** can run a script of the vault, or a command line for the system's shell. Such a line is kept in the vault's settings with its command, unlike the program for each extension, so a synced vault can bring one. It is still the user's choice on each device: the exact line is shown and approved there before it first runs, and whenever it changes. What is in a note reaches it only as input, never as part of the line.

## Considered Options

- **JavaScript in a sandboxed frame, as plugins run (ADR-0029):** isolated, and it would work on the web and Android. But it is one language only, and a second way with its own API would be needed for the others.
- **Both:** two APIs to document and keep the same.
- **`<% %>` marks with code inside the note, as Templater has:** the code has no editor of its own, a Typst or YAML file with it does not parse, and a drawing or a spreadsheet has no place for it.
- **One key for each run of the app, or one kept in the vault:** a key in the vault is synced and never expires, and one for the app's run works after the script ends. A key for each run of a script, given in its environment, costs nothing more.

## Consequences

- An approval is the hash of a script's extension and text, kept in the app's data. The extension counts because another program can read the same text as something else.
- Only the script itself is shown and approved. Files that it loads, such as a module next to it, are not, and the question says so: what a program loads cannot be told without running it.
- The shell reads the script right before it starts the program, which reads the file again. A script replaced in that moment would run as it is then.
- A script that is stopped ends with the programs it started, but not with one that made a process group of its own.
- Scripts work only on the desktop, and need their language installed.
- The API only reads. This is a promise about the API, not about scripts.
- `/ask` answers when the user does. It keeps the connection alive meanwhile, because some clients give up on a silent one. The time limit of a script stands still while a question is open, so a question lasts as long as its window: closing it, or loading its page anew, stops the script.
- Every program and web page on the device can reach the port. A request needs the key of the run, and one with an `Origin`, or a `Host` other than the address given, is refused before that. The second stops a page whose own name leads to `127.0.0.1`. There are no CORS headers.
- The API reads what the vault core reads: a link in the vault to a folder elsewhere is part of the vault there too. It reads only the vault the script is in, also when another is opened meanwhile.
- The key is in the script's environment, which the user's other programs can read, as they can the notes themselves. Other users of the device cannot.
