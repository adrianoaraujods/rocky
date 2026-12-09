/**
 * The webview's half of the CI launch test (src-tauri/src/launch_test.rs):
 * waits for the sample note to render, checks that a system font family
 * reaches the engine, measures how WebKitGTK paints frames, opens a folder
 * vault through the native core, and reports to
 * the shell, which exits with the verdict. Loaded only under test.
 */
import type { Client } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { invoke } from "@tauri-apps/api/core"

export type LaunchTestConfig = {
  /** A system font family a note should be able to use. */
  font: string
  /** A folder holding `Ideas.typ` to open as a vault, if any. */
  vault?: string | null
}

/** The line written into the vault's note (scripts/launch-test.mjs). */
const SAVED_LINE = "Saved by the launch test."

declare global {
  interface Window {
    rockyLaunchTest?: LaunchTestConfig
  }
}

const RENDER_TIMEOUT = 90_000
const FRAME_SELECTOR = '[data-typst-frame][aria-label="Rendered Typst"]'

export async function runLaunchTest(
  engine: Engine,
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
  await invoke("launch_test_report", {
    report: { ...report, userAgent: navigator.userAgent },
  })
}

async function check(
  engine: Engine,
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

  return {
    ok: frames > 0 && glyphs.length > 0 && missingGlyphs === 0 && systemFont.ok,
    frames,
    glyphs: glyphs.length,
    missingGlyphs,
    systemFont,
    painting: { firstFramesMs, ...painting },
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
 * transport), reads its note and saves an edit; the driver then checks the
 * file on disk.
 */
async function checkVault(client: Client, folder: string) {
  await client.openVault({ kind: "folder", path: folder })
  const tree = await client.tree()
  const notes = tree.children.map((node) => node.path)
  const text = await client.readNote("Ideas.typ")
  await client.writeNote("Ideas.typ", `${text}\n${SAVED_LINE}\n`)
  const recent = await client.recentVaults()
  return {
    ok:
      notes.includes("Ideas.typ") &&
      text === "= Ideas\n" &&
      (await client.readNote("Ideas.typ")).includes(SAVED_LINE) &&
      recent.length === 1,
    notes,
    recent: recent.length,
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
