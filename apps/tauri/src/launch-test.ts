/**
 * The webview's half of the CI launch tests: waits for the sample note to
 * render, checks that a system font family reaches the engine, measures how
 * fast the engine compiles and how the webview paints frames, opens a folder
 * vault through the native core when given one, and reports.
 *
 * - Desktop (src-tauri/src/launch_test.rs, scripts/launch-test.mjs): the
 *   report goes to the shell, which prints it and exits with the verdict.
 * - Android (scripts/android-launch-test.mjs): the driver sets the config
 *   over the WebView's DevTools protocol and reads the report back from
 *   `window.rockyLaunchTestReport`.
 *
 * Loaded only under test.
 */
import type { Client } from "@rocky/client"
import type { Engine, NoteInput } from "@rocky/engine"
import { invoke } from "@tauri-apps/api/core"

export type LaunchTestConfig = {
  /** A system font family a note should be able to use. */
  font: string
  /** Where the report goes: the shell (default) or `window`. */
  report?: "shell" | "window"
  /** A folder holding `Ideas.typ` to open as a vault, if any. */
  vault?: string | null
}

/** The line written into the vault's note (scripts/launch-test.mjs). */
const SAVED_LINE = "Saved by the launch test."

declare global {
  interface Window {
    rockyLaunchTest?: LaunchTestConfig
    rockyLaunchTestReport?: Record<string, unknown>
  }
}

/** What the app compiled while under test, and how long each compile took. */
type CompileLog = { input: NoteInput; ms: number }[]

export type TimedEngine = Engine & { log: CompileLog }

/**
 * Wraps `engine` so every compile the app asks for is timed. The first one
 * includes loading the engine's WASM in its worker.
 */
export function timeCompiles(engine: Engine): TimedEngine {
  const log: CompileLog = []
  return {
    ...engine,
    log,
    async compile(input) {
      const started = performance.now()
      const result = await engine.compile(input)
      log.push({ input, ms: performance.now() - started })
      return result
    },
  }
}

const RENDER_TIMEOUT = 90_000
const FRAME_SELECTOR = '[data-typst-frame][aria-label="Rendered Typst"]'

export async function runLaunchTest(
  engine: TimedEngine,
  client: Client,
  config: LaunchTestConfig,
): Promise<void> {
  let report: Record<string, unknown>
  try {
    report = await check(engine, config)
    if (config.vault) {
      const vault = await checkVault(client, config.vault)
      report = { ...report, ok: report.ok === true && vault.ok, vault }
    }
  } catch (error) {
    report = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  report = {
    ...report,
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
  }
  if (config.report === "window") window.rockyLaunchTestReport = report
  else await invoke("launch_test_report", { report })
}

async function check(
  engine: TimedEngine,
  config: LaunchTestConfig,
): Promise<Record<string, unknown>> {
  await until(
    () => document.querySelectorAll(FRAME_SELECTOR).length > 0,
    RENDER_TIMEOUT,
    "the sample note rendered no frames",
  )
  const firstFramesMs = Math.round(performance.now())
  await document.fonts.ready

  const frames = document.querySelectorAll(FRAME_SELECTOR).length
  const glyphs = document.querySelectorAll(`${FRAME_SELECTOR} use`)
  const missingGlyphs = [...glyphs].filter((use) => {
    const href = use.getAttribute("href") ?? use.getAttribute("xlink:href")
    return href?.startsWith("#") && !document.getElementById(href.slice(1))
  }).length

  const systemFont = await checkSystemFont(engine, config.font)
  const painting = await measurePainting()
  const compiling = await measureCompiling(engine)

  return {
    ok: frames > 0 && glyphs.length > 0 && missingGlyphs === 0 && systemFont.ok,
    frames,
    glyphs: glyphs.length,
    missingGlyphs,
    systemFont,
    painting: { firstFramesMs, ...painting },
    compiling,
  }
}

/**
 * How fast the engine compiles the note the app opened: the app's first
 * compile (which loads the WASM and typesets everything), then edits as
 * typing makes them: each one changes a word in a new last paragraph and
 * compiles with every other frame's SVG already held.
 */
async function measureCompiling(engine: TimedEngine) {
  const first = engine.log[0]
  if (!first) return { error: "the app compiled nothing" }
  const { frames } = await engine.compile(first.input)
  const knownFrames = frames.map((frame) => frame.hash)
  const times: number[] = []
  for (let edit = 0; edit < 20; edit++) {
    const text = `${first.input.text}\n\nEdit number ${edit}.\n`
    const started = performance.now()
    await engine.compile({ ...first.input, text, knownFrames })
    times.push(performance.now() - started)
  }
  const sorted = times.toSorted((a, b) => a - b)
  const at = (q: number) =>
    Math.round(sorted[Math.floor(q * (sorted.length - 1))] ?? 0)
  return {
    noteChars: first.input.text.length,
    frames: frames.length,
    width: first.input.width,
    firstCompileMs: Math.round(first.ms),
    edit: { runs: sorted.length, medianMs: at(0.5), p95Ms: at(0.95) },
  }
}

/** Compiles a note set in `family`, which only the system has. */
async function checkSystemFont(engine: Engine, family: string) {
  const result = await engine.compile({
    path: "launch-test/system-font.typ",
    text: `#set text(font: ${JSON.stringify(family)})\n\nSet in a system font.\n`,
    width: 600,
  })
  const unknown = result.diagnostics.filter((d) =>
    d.message.startsWith("unknown font family"),
  )
  return {
    family,
    ok: unknown.length === 0 && result.frames.length > 0,
    diagnostics: unknown.map((d) => d.message),
  }
}

/**
 * Opens `folder` as a vault through the native core (the Tauri commands
 * transport), reads its note and saves an edit (the driver then checks the
 * file on disk), then creates, renames and titles a note in it.
 */
async function checkVault(client: Client, folder: string) {
  await client.openVault({ kind: "folder", path: folder })
  const tree = await client.tree()
  const notes = tree.children.map((node) => node.path)
  const text = await client.readNote("Ideas.typ")
  await client.writeNote("Ideas.typ", `${text}\n${SAVED_LINE}\n`)
  const recent = await client.recentVaults()
  // What the next start would open, and that it can be forgotten.
  const last = await client.lastVault?.()
  if (last) await client.forgetLastVault?.(last)
  const forgotten = (await client.lastVault?.()) === null
  for (const vault of recent) await client.removeRecentVault?.(vault)
  const removed = (await client.recentVaults()).length === 0
  // Create, rename and properties go through the native commands too.
  const newFolder = await client.createFolder("", "Launch test")
  const created = await client.createNote(newFolder, "Draft")
  const renamed = await client.rename(created, "Final")
  const withTitle = await client.writeProperties("= Final\n", [
    { key: "title", value: "Launch test" },
  ])
  await client.writeNote(renamed, withTitle)
  const { title } = await client.readProperties(await client.readNote(renamed))
  // A child of the plain note turns it into a folder note (ADR-0025).
  const child = await client.createChildNote(renamed, "Child")
  return {
    ok:
      notes.includes("Ideas.typ") &&
      text === "= Ideas\n" &&
      (await client.readNote("Ideas.typ")).includes(SAVED_LINE) &&
      recent.length === 1 &&
      last?.kind === "folder" &&
      forgotten &&
      removed &&
      renamed === "Launch test/Final.typ" &&
      title === "Launch test" &&
      child.path === "Launch test/Final/Child.typ" &&
      child.parent === "Launch test/Final/Final.typ",
    notes,
    recent: recent.length,
    last,
    forgotten,
    removed,
    renamed,
    title,
    child,
  }
}

/**
 * How smoothly the webview paints frames: animation-frame intervals while
 * every frame is repainted (a theme switch recompiles the note) and while
 * the page scrolls.
 */
async function measurePainting() {
  const first = document.querySelector(FRAME_SELECTOR)
  const before = first?.innerHTML
  const toggle = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Switch to"]',
  )
  const started = performance.now()
  const repaint = recordFrames()
  toggle?.click()
  await until(
    () => document.querySelector(FRAME_SELECTOR)?.innerHTML !== before,
    30_000,
    "frames were not repainted after a theme switch",
  )
  const themeRepaintMs = Math.round(performance.now() - started)
  await nextFrames(10)
  const repaintFrames = repaint.stop()

  const scroll = recordFrames()
  const scroller = document.scrollingElement ?? document.documentElement
  for (let step = 0; step < 120; step++) {
    scroller.scrollTop = (step % 60) * 20
    await nextFrames(1)
  }
  const scrollFrames = scroll.stop()

  return {
    themeRepaintMs,
    duringRepaint: summary(repaintFrames),
    duringScroll: summary(scrollFrames),
  }
}

function recordFrames(): { stop(): number[] } {
  const intervals: number[] = []
  let last = performance.now()
  let running = true
  const tick = (now: number) => {
    if (!running) return
    intervals.push(now - last)
    last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return {
    stop() {
      running = false
      return intervals
    },
  }
}

function summary(intervals: number[]) {
  const sorted = intervals.toSorted((a, b) => a - b)
  const at = (q: number) =>
    Math.round(
      sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0,
    )
  return {
    frames: sorted.length,
    medianMs: at(0.5),
    p95Ms: at(0.95),
    maxMs: Math.round(sorted.at(-1) ?? 0),
    // Intervals over two 60 Hz frames: visible stutter.
    longFrames: sorted.filter((ms) => ms > 33.4).length,
  }
}

function nextFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    const step = () => (--count <= 0 ? resolve() : requestAnimationFrame(step))
    requestAnimationFrame(step)
  })
}

async function until(
  condition: () => boolean,
  timeout: number,
  message: string,
): Promise<void> {
  const deadline = performance.now() + timeout
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(message)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
