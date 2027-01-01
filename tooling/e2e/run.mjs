#!/usr/bin/env node
// pnpm e2e [options] [spec files] [Playwright options]
//
// Builds what the browser tests need, runs them and prints only the failures.
// One run at a time on the machine: a second one waits for the first.
//
//   --suite web|server      only that suite (default: both)
//   --browser chromium|firefox   only that browser (default: both)
//   --workers <n>           tests at the same time (default: from the CPUs and memory)
//
// `pnpm test:e2e` is what CI runs; this runs the same tests. Those tagged
// @network only run when asked for, with `--grep @network`.
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { availableParallelism, tmpdir, totalmem } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs, stripVTControlCharacters } from "node:util"

const script = fileURLToPath(import.meta.url)
const root = resolve(dirname(script), "../..")
const LOCK = join(tmpdir(), "rocky-e2e.lock")

// Run again under the lock, which is let go when that process ends, however it does.
if (!process.env.ROCKY_E2E_LOCKED && hasFlock()) {
  const free = spawnSync("flock", ["-n", LOCK, "true"]).status === 0
  if (!free) console.log("waiting for another e2e run on this machine to end")
  const locked = spawnSync(
    "flock",
    [LOCK, process.execPath, script, ...process.argv.slice(2)],
    { stdio: "inherit", env: { ...process.env, ROCKY_E2E_LOCKED: "1" } },
  )
  process.exit(locked.status ?? 1)
}

const { values, tokens } = parseArgs({
  options: {
    suite: { type: "string" },
    browser: { type: "string" },
    workers: { type: "string" },
  },
  strict: false,
  allowPositionals: true,
  tokens: true,
})
// Everything else goes to Playwright as it was written.
const own = new Set(
  tokens
    .filter(
      (token) =>
        token.kind === "option" &&
        token.name in { suite: 1, browser: 1, workers: 1 },
    )
    .flatMap((token) =>
      token.inlineValue ? [token.index] : [token.index, token.index + 1],
    ),
)
const passed = process.argv.slice(2).filter((_, index) => !own.has(index))
for (const [name, allowed] of [
  ["suite", ["web", "server"]],
  ["browser", ["chromium", "firefox"]],
])
  if (values[name] !== undefined && !allowed.includes(values[name]))
    fail(`--${name} is ${allowed.join(" or ")}`)
const workers = Number(
  values.workers ??
    Math.max(
      1,
      Math.min(
        Math.floor(availableParallelism() / 2.4),
        Math.floor(totalmem() / 1.6e9),
      ),
    ),
)
if (!Number.isInteger(workers) || workers < 1)
  fail("--workers is a number from 1")

const started = Date.now()
build()
const results = mkdtempSync(join(tmpdir(), "rocky-e2e-"))
process.on("exit", () => rmSync(results, { recursive: true, force: true }))

const outcomes = []
if (values.suite !== "server")
  outcomes.push(
    await playwright("web", "web", [
      `--workers=${workers}`,
      ...(values.browser ? [`--project=${values.browser}`] : []),
    ]),
  )
if (values.suite !== "web")
  // The tests of one server share its vault, so they run one by one. More
  // servers, each with its own vault, share out the tests.
  outcomes.push(
    ...(await Promise.all(
      Object.entries(servers()).flatMap(([browser, count]) =>
        Array.from({ length: count }, (_, index) =>
          playwright("server", `server-${browser}-${index + 1}`, [
            `--project=${browser}`,
            `--shard=${index + 1}/${count}`,
          ]),
        ),
      ),
    )),
  )
report(outcomes)

/** How many servers each browser gets. Firefox takes nearly twice as long. */
function servers() {
  if (values.browser) return { [values.browser]: workers }
  const chromium = Math.max(1, Math.floor(workers * 0.38))
  return { chromium, firefox: Math.max(1, workers - chromium) }
}

function hasFlock() {
  return spawnSync("flock", ["--version"]).status === 0
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

function build() {
  const commands = [
    ["pnpm", ["exec", "turbo", "run", "build", "--filter=@rocky/web"]],
  ]
  if (values.suite !== "web")
    commands.push([
      "cargo",
      ["build", "--quiet", "--package", "rocky-server", "--locked"],
    ])
  for (const [command, args] of commands) {
    const done = spawnSync(command, args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1e9,
      env: {
        ...process.env,
        ROCKY_CLIENT_WASM_PREBUILT: "1",
        ROCKY_SPELLING_WASM_PREBUILT: "1",
        ROCKY_ENGINE_WASM_PREBUILT: "1",
      },
    })
    if (done.status !== 0)
      fail(
        `${done.stdout ?? ""}${done.stderr ?? done.error}\nthe build failed; no test was run`,
      )
  }
  console.log(`built in ${seconds(started)}`)
}

async function playwright(suite, name, args) {
  const app = join(root, "apps", suite)
  const file = join(results, `${name}.json`)
  const port = await freePort()
  const child = spawn(
    "pnpm",
    [
      "exec",
      "playwright",
      "test",
      "--reporter=json",
      "--pass-with-no-tests",
      // Also splits the tests of one file, over workers and over shards.
      "--fully-parallel",
      `--output=${join(root, "test-results", name)}`,
      ...args,
      // They need the live package registry, and CI leaves them out too.
      ...(passed.some((arg) => arg.includes("@network"))
        ? []
        : ["--grep-invert=@network"]),
      ...passed,
    ],
    {
      cwd: app,
      env: {
        ...process.env,
        PLAYWRIGHT_JSON_OUTPUT_FILE: file,
        [suite === "web" ? "ROCKY_E2E_PORT" : "ROCKY_SERVER_E2E_PORT"]:
          String(port),
      },
    },
  )
  let output = ""
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => (output = (output + data).slice(-4000)))
  const code = await new Promise((done) => child.on("close", done))
  if (suite === "server")
    rmSync(join(root, "test-results", `vault-${port}`), {
      recursive: true,
      force: true,
    })
  return {
    suite,
    name,
    code,
    output,
    data: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined,
  }
}

function freePort() {
  return new Promise((done, failed) => {
    const server = createServer()
    server.on("error", failed)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

function report(runs) {
  const count = { passed: 0, failed: 0, flaky: 0, skipped: 0 }
  const failures = []
  let broken = false
  for (const { suite, name, code, output, data } of runs) {
    const before = failures.length
    for (const { spec, test } of testsIn(data?.suites ?? [])) {
      const status =
        { expected: "passed", unexpected: "failed" }[test.status] ?? test.status
      count[status] += 1
      if (status !== "failed" && status !== "flaky") continue
      const error = test.results.flatMap((result) => result.errors)[0]
      const path = relative(root, resolve(data.config.rootDir, spec.file))
      failures.push(
        `${status.toUpperCase()} [${suite} ${test.projectName}] ${path}:${spec.line} ${spec.title}\n` +
          indent(
            stripVTControlCharacters(
              error?.message ?? test.results.at(-1)?.status ?? "",
            ),
          ),
      )
    }
    // Something other than a test failed: the server, a spec that doesn't load.
    if (
      !data ||
      data.errors.length > 0 ||
      (code !== 0 && failures.length === before)
    ) {
      broken = true
      const errors =
        data?.errors.map((error) => error.message).join("\n") || output
      failures.push(
        `${name} did not run properly (exit ${code})\n${indent(stripVTControlCharacters(errors))}`,
      )
    }
  }
  if (failures.length > 0) console.log(`\n${failures.join("\n\n")}\n`)
  const total = Object.values(count).reduce((sum, value) => sum + value, 0)
  console.log(
    `${Object.entries(count)
      .map(([name, value]) => `${value} ${name}`)
      .join(", ")} in ${seconds(started)}`,
  )
  if (total === 0) fail("no test matches")
  process.exitCode = broken || count.failed > 0 ? 1 : 0
}

function* testsIn(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? [])
      for (const test of spec.tests) yield { spec, test }
    yield* testsIn(suite.suites ?? [])
  }
}

function indent(text) {
  return text
    .split("\n")
    .slice(0, 20)
    .map((line) => `  ${line}`)
    .join("\n")
}

function seconds(since) {
  return `${Math.round((Date.now() - since) / 1000)} s`
}
