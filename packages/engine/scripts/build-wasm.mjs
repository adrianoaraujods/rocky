#!/usr/bin/env node
// Builds `rocky-engine` for wasm32 and generates its JS bindings into
// `packages/engine/wasm/` (gitignored).
//
// Needs the toolchain from rust-toolchain.toml (with the wasm32 target) and
// wasm-bindgen-cli at exactly the crate's wasm-bindgen version.
//
// ROCKY_ENGINE_WASM_PREBUILT=1 skips the build when `wasm/` was made from the Rust
// sources as they are now: CI builds it once and hands it to the other jobs as an
// artifact, and new worktrees get a copy. An outdated one is built again.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  HASH_FILE,
  isCurrent,
  sourcesHash,
} from "../../../tooling/wasm/sources.mjs"

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const root = resolve(pkg, "../..")
const out = join(pkg, "wasm")

if (
  process.env.ROCKY_ENGINE_WASM_PREBUILT === "1" &&
  existsSync(join(out, "rocky_engine_bg.wasm"))
) {
  if (isCurrent("rocky-engine", out)) {
    console.log("rocky-engine: using the prebuilt wasm in packages/engine/wasm")
    process.exit(0)
  }
  console.log(
    "rocky-engine: the wasm in packages/engine/wasm is not from these Rust sources; building it again",
  )
}

const run = (command, args) =>
  execFileSync(command, args, { cwd: root, stdio: "inherit" })

// wasm-bindgen refuses to process a module built by a different version.
const lock = readFileSync(join(root, "Cargo.lock"), "utf8")
const locked = /name = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lock)?.[1]
const cli = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" })
if (!locked || !cli.includes(locked)) {
  console.error(
    `rocky-engine: wasm-bindgen-cli ${locked} is required, found "${cli.trim()}".\n` +
      `Install it with: cargo install --locked wasm-bindgen-cli --version ${locked}`,
  )
  process.exit(1)
}

// Taken before the build, so sources edited during it count as changed.
const hash = sourcesHash("rocky-engine")
rmSync(join(out, HASH_FILE), { force: true })
run("cargo", [
  "build",
  "--package",
  "rocky-engine",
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
  join(root, "target/wasm32-unknown-unknown/release/rocky_engine.wasm"),
])
writeFileSync(join(out, HASH_FILE), `${hash}\n`)
