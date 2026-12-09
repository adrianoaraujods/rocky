#!/usr/bin/env node
// The Android launch test (spec #38, "Smoke"): installs a debug APK on the
// device adb sees (an emulator in CI, or a phone), starts Rocky, and runs the
// same in-webview check as the desktop launch test (src/launch-test.ts)
// through the WebView's DevTools protocol, which debug builds expose. It
// waits for the sample note to render and prints the report, which also
// times the engine's compiles on that device.
//
//   node scripts/android-launch-test.mjs <apk> [--report <file.json>]
//
// Needs `adb` on PATH. ROCKY_LAUNCH_TEST_FONT names the system font family
// the test expects (default "Roboto", which every Android ships).
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"

const PACKAGE = "io.github.adrianoaraujods.rocky"
const ACTIVITY = `${PACKAGE}/.MainActivity`
const TIMEOUT_MS = 240_000
const PORT = Number(process.env.ROCKY_ANDROID_DEVTOOLS_PORT ?? 9333)
const FONT = process.env.ROCKY_LAUNCH_TEST_FONT ?? "Roboto"

const args = process.argv.slice(2)
const reportIndex = args.indexOf("--report")
const reportFile = reportIndex >= 0 ? args.splice(reportIndex, 2)[1] : undefined
const [apk] = args
if (!apk) {
  console.error("usage: android-launch-test.mjs <apk> [--report <file.json>]")
  process.exit(2)
}

const adb = (...command) =>
  execFileSync("adb", command, { encoding: "utf8" }).trim()
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const deadline = Date.now() + TIMEOUT_MS

/** Retries `attempt` until it returns something, or fails at the deadline. */
async function until(what, attempt) {
  for (;;) {
    try {
      const value = await attempt()
      if (value !== undefined && value !== null && value !== "") return value
    } catch {
      // Not ready yet.
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(500)
  }
}

/** A minimal DevTools protocol client over the WebView's socket. */
async function connect(url) {
  const socket = new WebSocket(url)
  await new Promise((open, fail) => {
    socket.addEventListener("open", open, { once: true })
    socket.addEventListener(
      "error",
      () => fail(new Error(`could not connect to ${url}`)),
      { once: true },
    )
  })
  let id = 0
  const pending = new Map()
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data)
    const call = pending.get(message.id)
    if (!call) return
    pending.delete(message.id)
    if (message.error) call.fail(new Error(message.error.message))
    else call.done(message.result)
  })
  return {
    send(method, params = {}) {
      return new Promise((done, fail) => {
        pending.set(++id, { done, fail })
        socket.send(JSON.stringify({ id, method, params }))
      })
    },
    close: () => socket.close(),
  }
}

let forwarded = false
try {
  console.log(`launch test: installing ${apk}`)
  adb("install", "-r", "-t", resolve(apk))
  adb("shell", "am", "force-stop", PACKAGE)
  adb("logcat", "-c")
  adb("shell", "am", "start", "-W", "-n", ACTIVITY)

  const pid = await until("Rocky's process", () =>
    adb("shell", "pidof", PACKAGE),
  )
  const socket = await until("the WebView's DevTools socket", () =>
    adb("shell", "cat", "/proc/net/unix")
      .split("\n")
      .map((line) => line.trim().split(/\s+/).at(-1))
      .find((name) => name === `@webview_devtools_remote_${pid}`),
  )
  adb("forward", `tcp:${PORT}`, `localabstract:${socket.slice(1)}`)
  forwarded = true

  const page = await until("the app's page", async () => {
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    return targets.find((target) => target.type === "page")
  })
  const cdp = await connect(page.webSocketDebuggerUrl)
  await cdp.send("Page.enable")
  // The app runs its check when it starts with `window.rockyLaunchTest` set,
  // so set it before any script and load the app again.
  const config = JSON.stringify({ font: FONT, report: "window" })
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.rockyLaunchTest = ${config}`,
  })
  await cdp.send("Page.reload", { ignoreCache: true })

  const report = await until("the launch test's report", async () => {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "window.rockyLaunchTestReport",
      returnByValue: true,
    })
    return result.value
  })
  cdp.close()

  report.device = {
    model: adb("shell", "getprop", "ro.product.model"),
    android: adb("shell", "getprop", "ro.build.version.release"),
    abi: adb("shell", "getprop", "ro.product.cpu.abi"),
  }
  const pretty = JSON.stringify(report, null, 2)
  console.log(pretty)
  if (reportFile) writeFileSync(reportFile, `${pretty}\n`)
  if (!report.ok) {
    console.error("launch test: failed")
    process.exitCode = 1
  } else {
    console.log("launch test: Rocky started and rendered the sample note")
  }
} catch (error) {
  console.error(`launch test: ${error.message}`)
  try {
    console.error(adb("logcat", "-d", "-t", "200"))
  } catch {
    // No log to show.
  }
  process.exitCode = 1
} finally {
  if (forwarded) adb("forward", "--remove", `tcp:${PORT}`)
}
