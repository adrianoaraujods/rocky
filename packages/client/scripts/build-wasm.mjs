#!/usr/bin/env node
// Builds `rocky-wasm` (rocky-core for the web) for wasm32 and generates its
// JS bindings into `packages/client/wasm/` (gitignored).
//
// Needs the toolchain from rust-toolchain.toml (with the wasm32 target) and
// wasm-bindgen-cli at exactly the crate's wasm-bindgen version.
//
// ROCKY_CLIENT_WASM_PREBUILT=1 skips the build when `wasm/` is already there:
// CI builds it once and hands it to the other jobs as an artifact.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const root = resolve(pkg, "../..")
const out = join(pkg, "wasm")

if (
  process.env.ROCKY_CLIENT_WASM_PREBUILT === "1" &&
  existsSync(join(out, "rocky_wasm_bg.wasm"))
) {
  console.log("rocky-wasm: using the prebuilt wasm in packages/client/wasm")
  process.exit(0)
}

const run = (command, args) =>
  execFileSync(command, args, { cwd: root, stdio: "inherit" })

// wasm-bindgen refuses to process a module built by a different version.
const lock = readFileSync(join(root, "Cargo.lock"), "utf8")
const locked = /name = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lock)?.[1]
const cli = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" })
if (!locked || !cli.includes(locked)) {
  console.error(
    `rocky-wasm: wasm-bindgen-cli ${locked} is required, found "${cli.trim()}".\n` +
      `Install it with: cargo install --locked wasm-bindgen-cli --version ${locked}`,
  )
  process.exit(1)
}

run("cargo", [
  "build",
  "--package",
  "rocky-wasm",
  "--lib",
  "--target",
  "wasm32-unknown-unknown",
  "--release",
  "--locked",
])
run("wasm-bindgen", [
  "--target",
  "web",
  "--out-dir",
  out,
  join(root, "target/wasm32-unknown-unknown/release/rocky_wasm.wasm"),
])
