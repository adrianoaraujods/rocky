#!/usr/bin/env node
// Opens a vault in the desktop app and reports what it costs, on Linux.
//
//   cargo build --release -p rocky --features tauri/custom-protocol,tauri/devtools
//   node tooling/perf/measure-desktop.mjs <vault> [--seconds 40] [--runs 1]
//     [--use] [--edit] [--profile <file>] [--memory 9]
//
// The page is asked for its state through WebKit's inspector, which `devtools`
// lets in, so a page that hangs or dies still gives a result. Reported:
//   shown    from the start of the app until the vault's tree is there
//   freeze   the longest the page took to answer, and all over 100 ms added up
//   shell, page   the most memory of the app's process and of its page's (MB)
//   later    the CPU time both use in the last 10 s, when nothing happens
// `--use` does what a user does next, a step at a time, and gives how long each
// took to show and to answer again. `--edit` adds a file to the vault from
// outside, 10 s before the end, and removes it again. `--profile` writes where the page's time
// went. The app is stopped when it uses more than `--memory` GB.
import { spawn, spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: "string", default: "40" },
    runs: { type: "string", default: "1" },
    use: { type: "boolean", default: false },
    edit: { type: "boolean", default: false },
    profile: { type: "string" },
    memory: { type: "string", default: "9" },
    app: {
      type: "string",
      default: fileURLToPath(
        new URL("../../target/release/rocky", import.meta.url),
      ),
    },
  },
})
const vault = positionals[0] && resolve(positionals[0])
if (!vault || !existsSync(vault)) {
  console.error("usage: measure-desktop.mjs <vault> [options]")
  process.exit(2)
}
// Without settings the app offers a profile, and asks before anything else.
const settings = join(vault, ".rocky/settings.json")
/** What takes back everything this leaves behind, in the vault and running. */
const undo = new Set()
process.on("exit", () => {
  for (const each of undo) each()
})
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => process.exit(1))
if (!existsSync(settings)) {
  const folder = join(vault, ".rocky")
  const added = existsSync(folder) ? settings : folder
  undo.add(() => rmSync(added, { recursive: true, force: true }))
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    settings,
    JSON.stringify({ enabledPlugins: ["image", "code", "pdf", "markdown"] }),
  )
}

/** What the page shows: rows of the tree, elements in all, and any error. */
const PROBE = `({
  rows: document.querySelectorAll("[role=treeitem]").length,
  elements: document.getElementsByTagName("*").length,
  alert: document.querySelector("[role=alert]")?.textContent.slice(0, 200),
})`

/** The steps of `--use`: what is done, and what shows that it is there. */
const TYPE = (label, text) => `{
  const input = document.querySelector('input[aria-label="${label}"]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(text)})
  input.dispatchEvent(new Event("input", { bubbles: true }))
}`
const PRESS = (key, ctrlKey = false) =>
  `(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", code: "Key${key.toUpperCase()}", ctrlKey: ${ctrlKey}, bubbles: true, cancelable: true }))`
const FOLDER = (name) =>
  `[...document.querySelectorAll("[role=treeitem]")].find((row) => row.textContent.trim() === "${name}")`
const QUICK = `document.querySelector('[aria-label="Quick open results"]')`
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

// The app saves its tabs in the vault, and the next run would open them.
const layout = join(vault, ".rocky/layout.json")
const layoutBefore = existsSync(layout) ? readFileSync(layout) : undefined
function resetLayout() {
  if (layoutBefore) writeFileSync(layout, layoutBefore)
  else rmSync(layout, { force: true })
}
undo.add(resetLayout)

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const median = (list) =>
  list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]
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
  resetLayout()
  const data = mkdtempSync(join(tmpdir(), "rocky-perf-data-"))
  const own = join(data, "io.github.adrianoaraujods.rocky")
  mkdirSync(own)
  writeFileSync(join(own, "last-vault.json"), JSON.stringify(vault))
  const port = await freePort()
  const { WAYLAND_DISPLAY: _, ...env } = process.env
  const started = performance.now()
  const child = spawn(
    "dbus-run-session",
    ["xvfb-run", "-a", "-s", "-screen 0 1280x1024x24", resolve(values.app)],
    {
      env: {
        ...env,
        GDK_BACKEND: "x11",
        XDG_DATA_HOME: data,
        XDG_CACHE_HOME: join(data, "cache"),
        WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${port}`,
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  let output = ""
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => (output = (output + chunk).slice(-20_000)))
  const since = () => Math.round(performance.now() - started)
  const end = Number(values.seconds) * 1000

  const most = { shell: 0, page: 0 }
  /** What ended the app or its page early, if anything did. */
  const early = {}
  let pagePid
  const watch = setInterval(() => {
    let all = 0
    const found = processes(child.pid)
    for (const { name, pid } of found) {
      const memory = memoryOf(pid)
      all += memory
      if (name === "rocky") most.shell = Math.max(most.shell, memory)
      if (name === "WebKitWebProces") {
        most.page = Math.max(most.page, memory)
        pagePid ??= pid
      }
    }
    if (pagePid && !found.some(({ pid }) => pid === pagePid))
      early.died ??= `the page's process, after ${since()} ms`
    if (all > Number(values.memory) * 1000) {
      early.died ??= `stopped at ${Math.round(all)} MB, after ${since()} ms`
      stop()
    }
  }, 200)
  const stop = () => {
    for (const { pid } of processes(child.pid).toReversed())
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
  }
  const cleanUp = () => {
    stop()
    rmSync(data, { recursive: true, force: true })
  }
  undo.add(cleanUp)
  child.on(
    "exit",
    (code, signal) => (early.died ??= `the app: ${signal ?? code}`),
  )

  let shown
  let state
  let freeze = 0
  let frozen = 0
  let later
  let edited
  let steps
  try {
    const page = await connect(port, () => early.died || since() > end)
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
        state = value
        if (value.rows > 0) shown ??= since()
        if (values.use && !steps && value.rows > 0) {
          steps = {}
          for (const { name, act, done } of STEPS)
            steps[name] = await step(page, act, done, () => early.died)
        }
        if (since() > end - 10_000 && later === undefined) {
          later = cpu(child.pid)
          if (values.edit) edited = edit()
        }
        await sleep(50)
      }
      if (later !== undefined) later = cpu(child.pid) - later
      if (values.profile) await saveProfile(page, values.profile)
    }
  } finally {
    clearInterval(watch)
    edited?.()
    const outcome = early.died
    stop()
    await sleep(300)
    undo.delete(cleanUp)
    cleanUp()
    early.died = outcome
  }
  if (early.died) console.error(output.split("\n").slice(-8).join("\n"))
  return {
    shown,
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

/** The page's processes and the app's, and everything they started. */
function processes(root) {
  const byParent = new Map()
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      const close = stat.lastIndexOf(")")
      const fields = stat.slice(close + 2).split(" ")
      const list = byParent.get(Number(fields[1])) ?? []
      list.push({
        pid: Number(pid),
        name: stat.slice(stat.indexOf("(") + 1, close),
        ticks: Number(fields[11]) + Number(fields[12]),
      })
      byParent.set(Number(fields[1]), list)
    } catch {}
  const found = []
  const add = (pid) => {
    for (const child of byParent.get(pid) ?? []) {
      found.push(child)
      add(child.pid)
    }
  }
  add(root)
  return found
}

/** The memory only this process has, in MB. */
function memoryOf(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8")
    return Number(/RssAnon:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1000
  } catch {
    return 0
  }
}

/** The CPU time used so far, in ms. */
function cpu(root) {
  const own = processes(root).filter(({ name }) => /^rocky|^WebKit/.test(name))
  return own.reduce((sum, { ticks }) => sum + ticks * 10, 0)
}

/** The page over WebKit's inspector, once the app is there. */
async function connect(port, over) {
  let path
  while (!path) {
    if (over()) return undefined
    await sleep(50)
    const list = spawnSync("curl", [
      "-s",
      "--noproxy",
      "*",
      `http://127.0.0.1:${port}/`,
    ]).stdout.toString()
    path = /\/socket\/\d+\/\d+\/WebPage/.exec(list)?.[0]
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  let next = 1
  const waiting = new Map()
  const events = []
  let target
  const targeted = new Promise((done) => {
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data)
      if (message.method === "Target.targetCreated") {
        target ??= message.params.targetInfo.targetId
        done()
      }
      if (message.method !== "Target.dispatchMessageFromTarget") return
      const inner = JSON.parse(message.params.message)
      if (inner.id) waiting.get(inner.id)?.(inner)
      else events.push(inner)
    })
  })
  await Promise.race([targeted, sleep(10_000)])
  const send = (method, params = {}) => {
    const id = next++
    return new Promise((done) => {
      waiting.set(id, done)
      const message = JSON.stringify({ id, method, params })
      socket.send(
        JSON.stringify({
          id: next++,
          method: "Target.sendMessageToTarget",
          params: { targetId: target, message },
        }),
      )
    })
  }
  return {
    send,
    events,
    evaluate: async (expression) =>
      (await send("Runtime.evaluate", { expression, returnByValue: true }))
        .result?.result?.value,
  }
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

function freePort() {
  return new Promise((done) => {
    const server = createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}
