// The hash of the Rust sources a wasm build comes from. The build leaves it next
// to its output, so a copied or downloaded build can be told from an outdated one.
//
// node tooling/wasm/sources.mjs <crate> [root]   prints the hash
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const here = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

// Not a dotfile: CI's artifact upload leaves those out.
export const HASH_FILE = "sources.sha256"

// Tests and benches are not part of the build.
const SKIPPED = new Set(["tests", "benches", "target"])

/** The crate's folder and those of the workspace crates it depends on. */
function cratesOf(folder, found = new Set()) {
  if (found.has(folder)) return found
  found.add(folder)
  const manifest = readFileSync(join(folder, "Cargo.toml"), "utf8")
  for (const [, path] of manifest.matchAll(/\bpath\s*=\s*"([^"]+)"/g)) {
    const other = resolve(folder, path)
    if (existsSync(join(other, "Cargo.toml"))) cratesOf(other, found)
  }
  return found
}

function filesIn(folder, top = true) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (!entry.isDirectory()) return [path]
    return top && SKIPPED.has(entry.name) ? [] : filesIn(path, false)
  })
}

export function sourcesHash(crate, root = here) {
  const files = [
    ...["Cargo.toml", "Cargo.lock", "rust-toolchain.toml"].map((name) =>
      join(root, name),
    ),
    ...[...cratesOf(join(root, "crates", crate))].flatMap((folder) =>
      filesIn(folder),
    ),
  ]
  const named = new Map(
    files.map((file) => [relative(root, file).split(sep).join("/"), file]),
  )
  const hash = createHash("sha256")
  for (const name of [...named.keys()].toSorted()) {
    // Git may check text files out with CRLF on Windows.
    const text = readFileSync(named.get(name), "latin1").replaceAll(
      "\r\n",
      "\n",
    )
    hash.update(`${name}\0${text.length}\0`).update(text, "latin1")
  }
  return hash.digest("hex")
}

/** Whether the wasm build in `out` was made from the sources in `root`. */
export function isCurrent(crate, out, root = here) {
  const file = join(out, HASH_FILE)
  return (
    existsSync(file) &&
    readFileSync(file, "utf8").trim() === sourcesHash(crate, root)
  )
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [crate, root] = process.argv.slice(2)
  if (!crate || (root && !statSync(root).isDirectory())) {
    console.error("usage: sources.mjs <crate> [root]")
    process.exit(1)
  }
  console.log(sourcesHash(crate, root))
}
