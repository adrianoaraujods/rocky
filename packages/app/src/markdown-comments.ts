// `%%comments%%` in a line. `remark-obsidian-md` 3.2.0 leaves a `%%` that starts
// a line as text, and then takes the one that closes it for the start of a
// comment. Those of several lines are read before the parse (`readBlocks`).

type State = (code: number | null) => State | undefined
type Effects = {
  enter(type: string): void
  exit(type: string): void
  consume(code: number | null): void
}

const PERCENT = 37

function tokenize(effects: Effects, ok: State, nok: State): State {
  const start: State = (code) => {
    effects.enter("obsidianComment")
    effects.consume(code)
    return second
  }
  const second: State = (code) => {
    if (code !== PERCENT) return nok(code)
    effects.consume(code)
    return inside
  }
  const inside: State = (code) => {
    // One left open hides the rest of its line.
    if (code === null || code < -2) {
      effects.exit("obsidianComment")
      return ok(code)
    }
    effects.consume(code)
    return code === PERCENT ? closing : inside
  }
  const closing: State = (code) => {
    if (code !== PERCENT) return inside(code)
    effects.consume(code)
    effects.exit("obsidianComment")
    return ok
  }
  return start
}

/** Comments in a line, for micromark, in place of the library's. */
export const lineComments = {
  disable: { null: ["obsidianComment"] },
  text: { [PERCENT]: { name: "rockyComment", tokenize } },
}
