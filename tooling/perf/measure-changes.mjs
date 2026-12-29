#!/usr/bin/env node
// Measures the desktop app while other programs change the vault, on Linux.
//
//   node tooling/perf/measure-changes.mjs <vault> [--idle <minutes>]
//     [--only <scene,...>] [--app <binary>] [--memory 9]
//
// Needs what measure-desktop.mjs does. It makes a project in a folder of its
// own in the vault, `Projects/0 measured`, and removes it at the end. The scenes:
//   one       one file is added, five times
//   checkout  as `git checkout`: 2,000 files change, 300 go and 300 come
//   install   as `npm install`: 800 packages of 10 files, over about 4 s
//   log       a log file of 20 MB grows every 100 ms, for 15 s
//   shown     the same, with the log in the tab that is typed in
//   idle      nothing happens, for `--idle` minutes
// In all but the last a note is typed in and the tree is scrolled, by turns, 10
// times a second. Reported, in ms unless it says otherwise:
//   seen          from the last change on disk until the tree shows it
//   typing, scroll  from when it was due until it was drawn: median, 95%, most
//   frozen        the longest the page drew nothing
//   shell, page   the CPU time of the app's process and its page's
//   memory        what both use at the end, in MB
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { APP, median, sleep, startApp, undo } from "./desktop-app.mjs"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    idle: { type: "string", default: "0" },
    only: { type: "string", default: "one,checkout,install,log" },
    app: { type: "string", default: APP },
    memory: { type: "string", default: "9" },
  },
})
const vault = positionals[0] && resolve(positionals[0])
if (!vault || !existsSync(join(vault, "Projects"))) {
  console.error("usage: measure-changes.mjs <vault with Projects> [options]")
  process.exit(2)
}

const NAME = "0 measured"
const own = join(vault, "Projects", NAME)
if (existsSync(own)) {
  console.error(`${own} is there already`)
  process.exit(2)
}
undo.add(() => rmSync(own, { recursive: true, force: true }))
const SOURCES = 2000
const source = (n) => join(own, "src", `part ${n % 100}`, `file ${n}.js`)
const line = (n, edit) => `export const value${n} = "${edit}"\n`.repeat(20)
for (let part = 0; part < 100; part++)
  mkdirSync(join(own, "src", `part ${part}`), { recursive: true })
for (let n = 0; n < SOURCES; n++) writeFileSync(source(n), line(n, "first"))
writeFileSync(join(own, "typing.md"), "# Typing\n\n")
writeFileSync(join(own, "server.log"), "x".repeat(99).concat("\n").repeat(2e5))

/** Runs in the page: types and scrolls, and notes how long each took. */
const PAGE = `(() => {
  const seen = {}, wanted = new Set()
  const m = window.measured = { typing: [], scroll: [], frozen: 0, seen }
  const row = (path) => document.querySelector('[data-row="' + CSS.escape(path) + '"]')
  new MutationObserver(() => {
    for (const path of wanted) if (row(path)) { seen[path] = Date.now(); wanted.delete(path) }
  }).observe(document.body, { childList: true, subtree: true })
  m.want = (path) => { wanted.add(path) }
  let last = performance.now()
  const frame = () => {
    if (!m.on) return
    const now = performance.now()
    m.frozen = Math.max(m.frozen, now - last)
    last = now
    requestAnimationFrame(frame)
  }
  let turn = 0, due = 0
  const drawn = (list, from) => requestAnimationFrame(() => setTimeout(() => list.push(performance.now() - from)))
  const act = () => {
    if (!m.on) return
    const from = due
    if (turn++ % 2) {
      const view = [...document.querySelectorAll(".cm-content")].find((one) => one.checkVisibility())
      view.focus()
      document.execCommand("insertText", false, turn % 100 === 1 ? "\\n" : "x")
      drawn(m.typing, from)
    } else {
      const tree = document.querySelector("[role=tree]").closest("nav")
      // A row that is waited for stays in view.
      const [step, most] = wanted.size ? [60, 180] : [300, 3000]
      tree.scrollTop = (tree.scrollTop + step) % most
      drawn(m.scroll, from)
    }
    due = Math.max(due + 100, performance.now())
    setTimeout(act, due - performance.now())
  }
  m.start = () => { Object.assign(m, { typing: [], scroll: [], frozen: 0, on: true }); last = due = performance.now(); frame(); act() }
  m.stop = () => { m.on = false }
})()`

const app = await startApp(resolve(values.app), vault, {
  memory: Number(values.memory),
})
const SHELL = /^rocky/
const WEB = /^WebKitWebProces/
let failed = false
try {
  const page = await app.connect(() => app.since() > 120_000)
  /** Waits for `expression` to hold in the page. */
  const until = async (expression, ms = 60_000) => {
    for (const from = Date.now(); Date.now() - from < ms; await sleep(50))
      if (await page.evaluate(expression)) return true
    if (app.early.died) throw new Error(app.early.died)
    return false
  }
  const click = async (path) => {
    const row = `document.querySelector('[data-row="${path}"]')`
    if (!(await until(`!!${row}`))) throw new Error(`no row ${path}`)
    await page.evaluate(`${row}.click()`)
  }
  await click("Projects")
  await click(rowOf(own))
  await click(rowOf(join(own, "typing.md")))
  if (!(await until(`!!document.querySelector(".cm-content")`)))
    throw new Error("the note did not open")
  await page.evaluate(PAGE)
  await sleep(5000)

  /** Has `act` change the vault; `last` is the row that shows it was seen. */
  const scene = async (name, act, last, least = 3000) => {
    if (last)
      await page.evaluate(`measured.want(${JSON.stringify(rowOf(last))})`)
    await page.evaluate("measured.start()")
    const cpu = [app.cpu(SHELL), app.cpu(WEB)]
    const started = Date.now()
    await act()
    const changed = Date.now()
    const seenAt = `measured.seen[${JSON.stringify(rowOf(last ?? ""))}]`
    if (last) await until(`!!${seenAt}`, 90_000)
    const seen = last && (await page.evaluate(seenAt))
    // What comes after is part of the cost.
    await sleep(Math.max(1000, least - (Date.now() - started)))
    const { typing, scroll, frozen } = await page.evaluate(
      "measured.stop(), { typing: measured.typing, scroll: measured.scroll, frozen: measured.frozen }",
    )
    const result = {
      changing: changed - started,
      seen: last && (seen ? seen - changed : "never"),
      typing: spread(typing),
      scroll: spread(scroll),
      frozen: Math.round(frozen),
      shell: app.cpu(SHELL) - cpu[0],
      page: app.cpu(WEB) - cpu[1],
      memory: [app.memory(SHELL), app.memory(WEB)].map(Math.round),
    }
    console.log(name, JSON.stringify(result))
    await sleep(3000)
    return result
  }

  const growLog = async () => {
    for (let n = 0; n < 150; n++) {
      appendFileSync(join(own, "server.log"), `GET /page ${n} 200\n`)
      await sleep(100)
    }
  }
  const scenes = {
    async one() {
      const all = []
      for (let n = 0; n < 5; n++) {
        const file = join(own, `added ${n}.js`)
        // At another moment of the sweeps each time.
        await sleep(n * 370)
        all.push(
          await scene(`one ${n}`, async () => writeFileSync(file, "1"), file),
        )
      }
      const seen = all.map((one) => one.seen)
      console.log("one: seen, median", median(seen), "most", Math.max(...seen))
    },
    checkout: () =>
      scene(
        "checkout",
        async () => {
          for (let n = 0; n < SOURCES; n++) {
            writeFileSync(source(n), line(n, "second"))
            if (n % 100 === 0) await sleep(10)
          }
          for (let n = 0; n < 300; n++) {
            rmSync(source(n))
            writeFileSync(source(n + SOURCES), line(n, "new"))
          }
          writeFileSync(join(own, "checked out.js"), "1")
        },
        join(own, "checked out.js"),
        10_000,
      ),
    install: () =>
      scene(
        "install",
        async () => {
          for (let pack = 0; pack < 800; pack++) {
            const folder = join(own, "node_modules", `package-${pack}`)
            mkdirSync(join(folder, "lib"), { recursive: true })
            writeFileSync(join(folder, "README.md"), `# Package ${pack}\n`)
            writeFileSync(join(folder, "package.json"), "{}")
            for (let n = 0; n < 8; n++)
              writeFileSync(join(folder, "lib", `${n}.js`), line(n, "lib"))
            if (pack % 10 === 0) await sleep(40)
          }
          writeFileSync(join(own, "installed.js"), "1")
        },
        join(own, "installed.js"),
        12_000,
      ),
    log: () => scene("log", growLog),
    async shown() {
      await click(rowOf(join(own, "server.log")))
      await sleep(3000)
      await scene("shown", growLog)
    },
  }
  for (const name of values.only.split(",").filter(Boolean))
    await scenes[name]()

  const minutes = Number(values.idle)
  if (minutes > 0) {
    // A caret that blinks costs the same in any vault, and hides the rest.
    await page.evaluate("document.activeElement.blur()")
    // The last writes have to settle first.
    await sleep(15_000)
    let before = [app.cpu(SHELL), app.cpu(WEB)]
    for (let minute = 1; minute <= minutes; minute++) {
      await sleep(60_000)
      const now = [app.cpu(SHELL), app.cpu(WEB)]
      const memory = [app.memory(SHELL), app.memory(WEB)].map(Math.round)
      console.log(
        `idle ${minute} min: shell ${now[0] - before[0]} ms, page ${now[1] - before[1]} ms, memory ${memory}`,
      )
      before = now
    }
  }
  console.log("most memory", JSON.stringify(app.most))
} catch (error) {
  failed = true
  console.error(String(error), app.output().split("\n").slice(-8).join("\n"))
} finally {
  await app.stop()
}
process.exit(failed ? 1 : 0)

/** The id of the row in the tree that shows `file`. */
function rowOf(file) {
  return file.slice(vault.length + 1)
}

/** The median of `list`, its 95th percentile and the most. */
function spread(list) {
  const sorted = list.toSorted((a, b) => a - b).map(Math.round)
  return [
    median(sorted),
    sorted[Math.floor(sorted.length * 0.95)],
    sorted.at(-1),
  ]
}
