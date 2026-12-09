#!/usr/bin/env node
// The Linux launch test (spec #38, "Smoke"): starts a built Rocky with
// ROCKY_LAUNCH_TEST=1 and waits for the report the app prints once the
// sample note has rendered (src-tauri/src/launch_test.rs, src/launch-test.ts).
//
//   node scripts/launch-test.mjs <executable> [--report <file.json>]
//
// <executable> is the AppImage, a binary from the deb, or
// target/release/rocky. Without a display it runs under xvfb-run.
// ROCKY_LAUNCH_TEST_FONT names the system font family the test expects
// (default "DejaVu Sans").
//
// It also opens a temporary folder as a vault through the native vault core
// (ROCKY_LAUNCH_TEST_VAULT), and checks that the note the app saved there
// reached the disk.
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const TIMEOUT_MS = 180_000
const PREFIX = "ROCKY_LAUNCH_TEST_REPORT "

const args = process.argv.slice(2)
const reportIndex = args.indexOf("--report")
const reportFile = reportIndex >= 0 ? args.splice(reportIndex, 2)[1] : undefined
const [executable] = args
if (!executable) {
  console.error("usage: launch-test.mjs <executable> [--report <file.json>]")
  process.exit(2)
}

const headless = !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
const command = headless ? "xvfb-run" : resolve(executable)
const commandArgs = headless
  ? [
      "--auto-servernum",
      "--server-args=-screen 0 1280x1024x24",
      resolve(executable),
    ]
  : []

const vault = mkdtempSync(join(tmpdir(), "rocky-launch-test-"))
writeFileSync(join(vault, "Ideas.typ"), "= Ideas\n")
/** What the app writes into the vault's note (src/launch-test.ts). */
const SAVED_LINE = "Saved by the launch test."

const child = spawn(command, commandArgs, {
  env: {
    ...process.env,
    ROCKY_LAUNCH_TEST: "1",
    ROCKY_LAUNCH_TEST_VAULT: vault,
    // AppImages need FUSE to mount themselves; CI runners lack it.
    APPIMAGE_EXTRACT_AND_RUN: "1",
  },
  stdio: ["ignore", "pipe", "inherit"],
})

let report
let output = ""
child.stdout.setEncoding("utf8")
child.stdout.on("data", (chunk) => {
  output += chunk
  process.stdout.write(chunk)
  for (const line of output.split("\n")) {
    if (line.startsWith(PREFIX))
      report ??= JSON.parse(line.slice(PREFIX.length))
  }
})

const timer = setTimeout(() => {
  console.error(`launch test: no report within ${TIMEOUT_MS / 1000} s`)
  child.kill("SIGTERM")
}, TIMEOUT_MS)

child.on("exit", (code, signal) => {
  clearTimeout(timer)
  const saved = readFileSync(join(vault, "Ideas.typ"), "utf8")
  rmSync(vault, { recursive: true, force: true })
  if (!report) {
    console.error(
      `launch test: Rocky exited (${signal ?? code}) without a report`,
    )
    process.exit(1)
  }
  console.log(JSON.stringify(report, null, 2))
  if (reportFile)
    writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`)
  if (!saved.includes(SAVED_LINE)) {
    console.error("launch test: the vault note was not saved to disk")
    process.exit(1)
  }
  if (!report.ok || code !== 0) {
    console.error(`launch test: failed (exit ${code})`)
    process.exit(1)
  }
  console.log(
    "launch test: Rocky started, rendered the sample note and saved a vault note",
  )
})
