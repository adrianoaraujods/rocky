// Writes the keywords that Lucide gives its icons, which `lucide-react` leaves
// out, to `lucide-keywords.json` of `@rocky/app`. They come from
// `lucide-static` of the same version. Run it after upgrading `lucide-react`:
//
// node tooling/icons/keywords.mjs
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const app = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../packages/app",
)
const { dependencies } = JSON.parse(
  readFileSync(join(app, "package.json"), "utf8"),
)
const version = dependencies["lucide-react"]
const response = await fetch(
  `https://registry.npmjs.org/lucide-static/-/lucide-static-${version}.tgz`,
)
if (!response.ok)
  throw new Error(`lucide-static ${version}: HTTP ${response.status}`)
const tags = JSON.parse(
  execFileSync("tar", ["-xzO", "package/tags.json"], {
    input: Buffer.from(await response.arrayBuffer()),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }),
)
const keywords = Object.fromEntries(
  Object.entries(tags).map(([name, words]) => [name, words.join(", ")]),
)
writeFileSync(
  join(app, "src/lucide-keywords.json"),
  `${JSON.stringify(keywords, null, 2)}\n`,
)
