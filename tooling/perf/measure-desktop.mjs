#!/usr/bin/env node
// Opens a vault in the desktop app and reports what it costs, on Linux.
//
//   cargo build --release -p rocky --features tauri/custom-protocol,tauri/devtools
//   node tooling/perf/measure-desktop.mjs <vault> [--seconds 40] [--runs 1]
//     [--restore] [--cold] [--use] [--edit] [--profile <file>] [--memory 9]
//
// The page is asked for its state through WebKit's inspector, which `devtools`
// lets in, so a page that hangs or dies still gives a result. Reported:
//   shown    from the start of the app until the vault's tree is there
//   painted  until the page drew anything
//   freeze   the longest the page took to answer, and all over 100 ms added up
//   shell, page   the most memory of the app's process and of its page's (MB)
//   later    the CPU time both use in the last 10 s, when nothing happens
// `--restore` starts with two notes and the backlinks open, as the last session
// left them, and gives until the note is there (`note`) and until its backlinks
// are known, which takes all notes (`known`). `--cold` drops the disk cache
// before each run, for which it needs `sudo`.
// `--use` does what a user does next, a step at a time, and gives how long each
// took to show and to answer again. `--edit` adds a file to the vault from
// outside, 10 s before the end, and removes it again. `--profile` writes where the page's time
// went. The app is stopped when it uses more than `--memory` GB.
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import {
  APP,
  FOLDER,
  median,
  PRESS,
  sleep,
  startApp,
  TYPE,
  undo,
} from "./desktop-app.mjs"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: "string", default: "40" },
    runs: { type: "string", default: "1" },
    restore: { type: "boolean", default: false },
    cold: { type: "boolean", default: false },
    use: { type: "boolean", default: false },
    edit: { type: "boolean", default: false },
    profile: { type: "string" },
    memory: { type: "string", default: "9" },
    app: {
      type: "string",
      default: APP,
    },
  },
})
const vault = positionals[0] && resolve(positionals[0])
if (!vault || !existsSync(vault)) {
  console.error("usage: measure-desktop.mjs <vault> [options]")
  process.exit(2)
}
/** Two small notes of the vault, the same ones each time. */
const open = values.restore
  ? readdirSync(join(vault, "Notes"), { recursive: true })
      .filter((path) => path.endsWith(".md") && path.includes("/"))
      .toSorted()
      .slice(0, 2)
      .map((path) => `Notes/${path}`)
  : undefined
/** The first words of their text, by which the page is seen to show one. */
const texts = open?.map((path) => {
  const text = readFileSync(join(vault, path), "utf8")
  return /^[a-z][a-z ]{30}/m.exec(text)?.[0]
})

/** What the page shows: rows of the tree, elements in all, and any error. */
const PROBE = `({
  painted: Math.round(performance.timeOrigin + performance.getEntriesByName("first-contentful-paint")[0]?.startTime),
  note: ${JSON.stringify(texts ?? [])}.some((text) => document.querySelector(".cm-content")?.textContent.includes(text)),
  known: document.body.textContent.includes("Links here"),
  rows: document.querySelectorAll("[role=treeitem]").length,
  elements: document.getElementsByTagName("*").length,
  alert: document.querySelector("[role=alert]")?.textContent.slice(0, 200),
})`

const QUICK = `document.querySelector('[aria-label="Quick open results"]')`
/** The steps of `--use`: what is done, and what shows that it is there. */
const STEPS = [
  {
    name: "a folder opens",
    act: `(${FOLDER("Projects")} ?? document.querySelector("[role=treeitem]")).click()`,
    done: `document.querySelectorAll("[role=treeitem]").length > 5`,
  },
  {
    name: "quick open",
    act: PRESS("o", true),
    done: `!!${QUICK}?.children.length && !document.body.textContent.includes("Loading titles")`,
  },
  {
    name: "a filter in it",
    act: `${TYPE("Filter notes", "river 1")}`,
    done: `!!${QUICK}?.querySelector("mark")`,
  },
  {
    name: "a note opens",
    act: PRESS("Enter"),
    done: `!!document.querySelector(".cm-content")`,
  },
  {
    name: "search opens",
    act: `[...document.querySelectorAll("button,[role=tab]")].find((one) => /^Search/.test(one.getAttribute("aria-label") ?? one.textContent)).click()`,
    done: `!!document.querySelector('input[aria-label="Search notes"]')`,
  },
  {
    name: "search for a letter",
    act: TYPE("Search notes", "e"),
    done: `!!document.querySelector('[aria-label="Search results"] li')`,
  },
]

const results = []
for (let run = 0; run < Number(values.runs); run++) {
  const result = await measure()
  console.log(JSON.stringify(result))
  results.push(result)
}
if (results.length > 1) {
  const medians = {}
  for (const [key, value] of Object.entries(results[0]))
    if (typeof value === "number")
      medians[key] = median(results.map((result) => result[key]))
  console.log(`median ${JSON.stringify(medians)}`)
}
process.exit(0)

async function measure() {
  const app = await startApp(resolve(values.app), vault, {
    memory: Number(values.memory),
    cold: values.cold,
    open,
  })
  const { since, early, most } = app
  const end = Number(values.seconds) * 1000
  let shown
  let note
  let known
  let painted
  let state
  let freeze = 0
  let frozen = 0
  let later
  let edited
  let steps
  try {
    const page = await app.connect(() => since() > end)
    if (page) {
      if (values.profile)
        await page.send("ScriptProfiler.startTracking", {
          includeSamples: true,
        })
      while (!early.died && since() < end) {
        const asked = performance.now()
        const answer = page.evaluate(PROBE)
        let value
        while (!early.died && since() < end + 20_000) {
          value = await Promise.race([answer, sleep(500)])
          if (value) break
        }
        const took = performance.now() - asked
        freeze = Math.max(freeze, took)
        if (took > 100) frozen += took
        if (!value) break
        const { painted: at, note: hasNote, known: hasLinks, ...rest } = value
        state = rest
        if (at) painted ??= at - app.startedAt
        if (hasNote) note ??= since()
        if (hasLinks) known ??= since()
        if (value.rows > 0) shown ??= since()
        if (values.use && !steps && value.rows > 0) {
          steps = {}
          for (const { name, act, done } of STEPS)
            steps[name] = await step(page, act, done, () => early.died)
        }
        if (since() > end - 10_000 && later === undefined) {
          later = app.cpu()
          if (values.edit) edited = edit()
        }
        await sleep(shown === undefined ? 10 : 50)
      }
      if (later !== undefined) later = app.cpu() - later
      if (values.profile) await saveProfile(page, values.profile)
    }
  } finally {
    edited?.()
    await app.stop()
  }
  if (early.died) console.error(app.output().split("\n").slice(-8).join("\n"))
  return {
    painted,
    shown,
    ...(open && { note, known }),
    freeze: Math.round(freeze),
    frozen: Math.round(frozen),
    shell: Math.round(most.shell),
    page: Math.round(most.page),
    later: later && Math.round(later),
    ...state,
    ...(steps && { steps }),
    ...(early.died && { died: early.died }),
  }
}

/** Does `act`, and gives the ms until `done` holds, and what is wrong if not. */
async function step(page, act, done, over) {
  await sleep(1000)
  const from = performance.now()
  const failed = await Promise.race([
    page.evaluate(
      `(() => { try { ${act} } catch (error) { return String(error) } })()`,
    ),
    sleep(30_000),
  ])
  if (failed) return failed
  while (!over() && performance.now() - from < 30_000) {
    const there = await Promise.race([page.evaluate(done), sleep(30_000)])
    if (there) return Math.round(performance.now() - from)
    await sleep(5)
  }
  return "did not happen"
}

/** Changes the vault as another program would; gives what undoes it. */
function edit() {
  const added = join(vault, "added by the test.js")
  writeFileSync(added, "const added = 1\n")
  const remove = () => rmSync(added, { force: true })
  undo.add(remove)
  return remove
}

function tally(counts, key) {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

/** The most frequent of `counts`, one on a line. */
function top(counts) {
  return [...counts]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([name, count]) => `${String(count).padStart(7)}  ${name}`)
    .join("\n")
}

/** Where the page's time went, by function: its own, and with what it calls. */
async function saveProfile(page, file) {
  void page.send("ScriptProfiler.stopTracking")
  let complete
  for (let tries = 0; tries < 200 && !complete; tries++) {
    await sleep(100)
    complete = page.events.find(
      ({ method }) => method === "ScriptProfiler.trackingComplete",
    )
  }
  const own = new Map()
  const whole = new Map()
  const traces = complete?.params.samples?.stackTraces ?? []
  for (const { stackFrames } of traces) {
    const names = stackFrames.map(
      (frame) =>
        `${frame.name || "(anonymous)"} ${frame.url.split("/").at(-1)}:${frame.line}:${frame.column}`,
    )
    if (names[0]) tally(own, names[0])
    for (const name of new Set(names)) tally(whole, name)
  }
  writeFileSync(
    file,
    `${traces.length} samples, about one a ms\n\nown time\n${top(own)}\n\nwith what it calls\n${top(whole)}\n`,
  )
}
