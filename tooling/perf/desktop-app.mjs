// Rocky's desktop app, started on a vault for the scripts in this folder to
// measure, and its page over WebKit's inspector. Linux only.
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
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/** The app as `cargo build --release` leaves it. */
export const APP = fileURLToPath(
  new URL("../../target/release/rocky", import.meta.url),
)

/** What takes back everything this leaves behind, in the vault and running. */
export const undo = new Set()
process.on("exit", () => {
  for (const each of undo) each()
})
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => process.exit(1))

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
export const median = (list) =>
  list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]

/** For the page to run: text typed in a field, a key pressed, a row found. */
export const TYPE = (label, text) => `{
  const input = document.querySelector('input[aria-label="${label}"]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(text)})
  input.dispatchEvent(new Event("input", { bubbles: true }))
}`
export const PRESS = (key, ctrlKey = false) =>
  `(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", code: "Key${key.toUpperCase()}", ctrlKey: ${ctrlKey}, bubbles: true, cancelable: true }))`
export const FOLDER = (name) =>
  `[...document.querySelectorAll("[role=treeitem]")].find((row) => row.textContent.trim() === "${name}")`

/** The plugins that show what a vault of code has. */
const SETTINGS = {
  enabledPlugins: ["image", "code", "pdf", "markdown"],
}

/**
 * Has the app open `vault` as it would for a user who was there before, and
 * without the tabs of an earlier run.
 */
function prepare(vault, open) {
  const folder = join(vault, ".rocky")
  const settings = join(folder, "settings.json")
  // Without settings the app offers a profile, and asks before anything else.
  if (!existsSync(settings)) {
    const added = existsSync(folder) ? settings : folder
    undo.add(() => rmSync(added, { recursive: true, force: true }))
    mkdirSync(folder, { recursive: true })
    writeFileSync(settings, JSON.stringify(SETTINGS))
  }
  const layout = join(folder, "layout.json")
  const before = layouts.has(vault)
    ? layouts.get(vault)
    : existsSync(layout)
      ? readFileSync(layout)
      : undefined
  const reset = () => {
    if (before) writeFileSync(layout, before)
    else rmSync(layout, { force: true })
  }
  if (layouts.has(vault)) reset()
  else undo.add(reset)
  layouts.set(vault, before)
  if (open) writeFileSync(layout, JSON.stringify(sessionOf(open)))
}

const tool = (toolId) => ({
  collapsed: false,
  panels: [{ tabs: [{ type: "tool", toolId, permanent: true }] }],
})
/** The layout of a session that left the notes at `paths` open. */
function sessionOf(paths) {
  const tabs = paths.map((path) => ({
    type: "plugin-file",
    pluginId: "markdown",
    documentType: "markdown",
    path,
  }))
  return {
    version: 1,
    main: { panels: [{ tabs }] },
    sidebars: { left: tool("files"), right: tool("backlinks") },
    focus: { zone: "main", panel: 0 },
  }
}
/** The layout each vault had. */
const layouts = new Map()

/** Has the disk read everything anew, as after the computer was started. */
function dropDiskCache() {
  const script = "sync; echo 3 > /proc/sys/vm/drop_caches"
  const { status } = spawnSync("sudo", ["-n", "sh", "-c", script])
  if (status !== 0) throw new Error("the disk cache could not be dropped")
}

/**
 * Starts `app` on `vault`, with the notes `open` that were open last; it is
 * stopped when it uses over `memory` GB. With `cold`, nothing is in the disk
 * cache.
 */
export async function startApp(app, vault, { memory, open, cold }) {
  prepare(vault, open)
  const data = mkdtempSync(join(tmpdir(), "rocky-perf-data-"))
  const own = join(data, "io.github.adrianoaraujods.rocky")
  mkdirSync(own)
  writeFileSync(join(own, "last-vault.json"), JSON.stringify(vault))
  const port = await freePort()
  const { WAYLAND_DISPLAY: _, ...env } = process.env
  if (cold) dropDiskCache()
  const started = performance.now()
  const startedAt = Date.now()
  const child = spawn(
    "dbus-run-session",
    ["xvfb-run", "-a", "-s", "-screen 0 1280x1024x24", app],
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

  const most = { shell: 0, page: 0 }
  /** What ended the app or its page early, if anything did. */
  const early = {}
  let pagePid
  const watch = setInterval(() => {
    let all = 0
    const found = processes(child.pid)
    for (const { name, pid } of found) {
      const used = memoryOf(pid)
      all += used
      if (name === "rocky") most.shell = Math.max(most.shell, used)
      if (name === "WebKitWebProces") {
        most.page = Math.max(most.page, used)
        pagePid ??= pid
      }
    }
    if (pagePid && !found.some(({ pid }) => pid === pagePid))
      early.died ??= `the page's process, after ${since()} ms`
    if (all > memory * 1000) {
      early.died ??= `stopped at ${Math.round(all)} MB, after ${since()} ms`
      kill()
    }
  }, 200)
  const kill = () => {
    for (const { pid } of processes(child.pid).toReversed())
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
  }
  const cleanUp = () => {
    kill()
    rmSync(data, { recursive: true, force: true })
  }
  undo.add(cleanUp)
  child.on(
    "exit",
    (code, signal) => (early.died ??= `the app: ${signal ?? code}`),
  )
  return {
    /** The ms since the app was started. */
    since,
    startedAt,
    /** The most memory each process used, in MB. */
    most,
    early,
    output: () => output,
    /** The page, once it is there; undefined when `over` says so first. */
    connect: (over) => connect(port, () => early.died || over()),
    /** The CPU time used so far, in ms; of the processes called `name` only. */
    cpu: (name = /^rocky|^WebKit/) =>
      processes(child.pid)
        .filter((one) => name.test(one.name))
        .reduce((sum, { ticks }) => sum + ticks * 10, 0),
    /** The memory in use now by the processes called `name`, in MB. */
    memory: (name) =>
      processes(child.pid)
        .filter((one) => name.test(one.name))
        .reduce((sum, { pid }) => sum + memoryOf(pid), 0),
    async stop() {
      clearInterval(watch)
      const { died } = early
      kill()
      await sleep(300)
      undo.delete(cleanUp)
      cleanUp()
      early.died = died
    },
  }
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

function freePort() {
  return new Promise((done) => {
    const server = createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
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

/** Notes what `page` runs from now on, until `saveProfile`. */
export const startProfile = (page) =>
  page.send("ScriptProfiler.startTracking", { includeSamples: true })

/**
 * Writes to `file` where the page's time went, by function: its own, and with
 * what it calls.
 */
export async function saveProfile(page, file) {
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
