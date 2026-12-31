#!/usr/bin/env node
// Makes a vault with made-up content for measuring Rocky with many files, the
// same one every time.
//
//   node tooling/perf/make-vault.mjs <new folder> [--files 161000]
//     [--shape code|notes] [--no-modules] [--links]
//
// `code`, the default shape, is a broad vault: of 161 files, 7 are Markdown
// notes, 4 are images or PDFs and 150 are code, in projects of many small
// folders with a `.git` folder each (not counted). Half of the projects have
// `node_modules`; `--no-modules` puts as many files in source folders instead.
// `notes` is a vault of 75% notes and 25% images.
//
// `--links` makes `node_modules` as pnpm does, with symbolic links. The files
// stay as many, but following the links leads to each by many paths.
import {
  existsSync,
  mkdirSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative } from "node:path"
import { parseArgs } from "node:util"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    files: { type: "string", default: "161000" },
    shape: { type: "string", default: "code" },
    "no-modules": { type: "boolean", default: false },
    links: { type: "boolean", default: false },
  },
})
const [root] = positionals
const files = Number(values.files)
if (
  !root ||
  !Number.isInteger(files) ||
  files < 100 ||
  !["code", "notes"].includes(values.shape)
) {
  console.error(
    "usage: make-vault.mjs <new folder> [--files <n>] [--shape code|notes] [--no-modules] [--links]",
  )
  process.exit(2)
}
if (existsSync(root)) {
  console.error(`${root} is there already`)
  process.exit(2)
}

// mulberry32, with a fixed seed.
let state = 42
function random() {
  state = (state + 0x6d2b79f5) | 0
  let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
}
const below = (limit) => Math.floor(random() * limit)

const WORDS =
  "amber basin cedar delta ember fjord grove harbor island juniper kernel lagoon meadow nectar orchard pebble quartz river summit timber umbra valley willow yonder zephyr about because through between with from into over".split(
    " ",
  )
/** Words that can name a file. */
const NAMES = 25
const nameAt = (number) => WORDS[number % NAMES]
const words = (count) =>
  Array.from({ length: count }, () => WORDS[below(WORDS.length)]).join(" ")

const made = new Set()
function write(path, content) {
  const full = join(root, path)
  const folder = dirname(full)
  if (!made.has(folder)) {
    mkdirSync(folder, { recursive: true })
    made.add(folder)
  }
  writeFileSync(full, content)
}

const share = (part) => Math.round(files * part)
const notes = values.shape === "code" ? share(7 / 161) : share(0.75)
const media = values.shape === "code" ? share(4 / 161) : files - notes
const code = files - notes - media

/** Files of a project; 100 of them have a README, a note. */
const PROJECT = 2500
/** Files in one package of `node_modules`. */
const PACKAGE = 25
// Up to half of the notes are the READMEs in the projects.
const readmes = Math.min(Math.floor(notes / 2), Math.ceil(code / PACKAGE))
const own = notes - readmes

const mediaName = (item) =>
  item % 4 === 3 ? `paper ${item}.pdf` : `image ${item}.png`
const noteName = (note) => `${nameAt(note)} ${note}`
function noteFolder(note) {
  // One large folder, and many small ones.
  if (note % 9 === 0) return "Notes/Inbox"
  const topic = Math.floor(note / 40)
  return `Notes/Area ${topic % 23}/${nameAt(topic)} ${topic}`
}

// One in five is a Typst note, where there are many.
const isTypst = (note) => values.shape === "notes" && note % 5 === 4
const notePath = (note) =>
  `${noteFolder(note)}/${noteName(note)}${isTypst(note) ? ".typ" : ".md"}`

for (let note = 0; note < own; note++) {
  const typst = isTypst(note)
  const yaml = [
    `title: ${words(3)}`,
    `aliases: [alias ${note}]`,
    `tags: [${nameAt(note % 7)}, ${nameAt(note % 11)}]`,
    `created: 2026-0${1 + (note % 9)}-1${note % 10}`,
  ].join("\n")
  // Its folder shows another note too.
  if (note % 200 === 7)
    write(
      `${noteFolder(note)}/.rocky.json`,
      JSON.stringify({ items: [`/${notePath(below(own))}`] }),
    )
  const sections = Array.from({ length: 1 + below(5) }, (_, section) => {
    const target = noteName(below(own))
    const image = random() < 0.2 ? mediaName(below(media)) : undefined
    return typst
      ? `= Section ${section} <s${section}>\n\n${words(60)}.\n\n#link("${target}")[${words(2)}]\n`
      : `## Section ${section}\n\n${words(60)}. See [[${target}]] and [[${noteName(below(own))}|${words(2)}]].\n${image ? `\n![[${image}]]\n` : ""}`
  }).join("\n")
  write(
    notePath(note),
    typst
      ? `/*---\n${yaml}\n---*/\n${sections}`
      : `---\n${yaml}\n---\n${sections}`,
  )
}

// One pixel, padded: the app only lists them.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
)
/** A PDF of one page that says `text`. */
function pdf(text) {
  const shown = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${shown.length} >>\nstream\n${shown}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  let file = "%PDF-1.4\n"
  const offsets = objects.map((object, index) => {
    const offset = file.length
    file += `${index + 1} 0 obj\n${object}\nendobj\n`
    return `${String(offset).padStart(10, "0")} 00000 n \n`
  })
  const start = file.length
  return `${file}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
}
for (let item = 0; item < media; item++)
  write(
    `Media/${item % 3 === 0 ? "All" : `${2010 + (item % 16)}/${1 + (item % 12)}`}/${mediaName(item)}`,
    item % 4 === 3
      ? pdf(words(8))
      : Buffer.concat([PIXEL, Buffer.alloc(200 + below(30_000), item)]),
  )

const TYPES = ["js", "ts", "py", "html", "css", "ts", "js", "json", "tsx", "py"]
/** Code of a real length: 1 KB or so, with some files much longer. */
const line = () => `const ${nameAt(below(25))} = "${words(6)}"\n`
const LINES = Array.from({ length: 200 }, line).join("")
const codeOf = (type) =>
  type === "json"
    ? `{ "name": "${words(1)}" }\n`
    : line() + LINES.slice(0, Math.floor(200 / (random() + 0.02)))

function link(from, to) {
  if (!existsSync(to) || existsSync(from)) return
  mkdirSync(dirname(from), { recursive: true })
  symlinkSync(relative(dirname(from), to), from)
}

const stored = (at) =>
  `node_modules/.pnpm/dep-${at}@1.0.0/node_modules/dep-${at}`
let links = 0
let writtenReadmes = 0
for (let file = 0, project = 0; file < code; project++) {
  const home = `Projects/${nameAt(project)} ${project}`
  const end = Math.min(code, file + PROJECT)
  const modules = !values["no-modules"] && project % 2 === 0
  for (let index = 0; file < end; index++) {
    // A project with dependencies has a tenth of the files of its own.
    const dependency = modules && index >= 10
    const folder = !dependency
      ? `${home}/${index % 5 === 0 ? "tests" : "src"}/${nameAt(index)}/${nameAt(index * 7)}-${index}`
      : values.links
        ? `${home}/${stored(index)}`
        : `${home}/node_modules/dep-${index}`
    if (writtenReadmes < readmes) {
      write(`${folder}/README.md`, `# Part ${index}\n\n${words(80)}\n`)
      writtenReadmes++
    }
    for (let item = 0; item < PACKAGE && file < end; item++, file++) {
      const type = TYPES[item % TYPES.length]
      const inside = item % 4 === 0 ? "" : `${nameAt(item % 4)}/`
      write(`${folder}/${inside}${nameAt(item)}.${type}`, codeOf(type))
    }
    if (!dependency || !values.links) continue
    // Each uses a few others, and the project's own parts use some of them.
    for (let use = index > 10 ? 0 : 3; use < 3; use++) {
      const other = 10 + below(index - 10)
      link(
        join(
          root,
          home,
          `node_modules/.pnpm/dep-${index}@1.0.0/node_modules/dep-${other}`,
        ),
        join(root, home, stored(other)),
      )
    }
    link(
      join(root, home, `packages/part-${index % 5}/node_modules/dep-${index}`),
      join(root, home, stored(index)),
    )
    links++
  }
  if (modules && values.links)
    // Its own packages use each other.
    for (let part = 1; part < 5; part++)
      for (let other = 0; other < part; other++)
        link(
          join(root, home, `packages/part-${part}/node_modules/part-${other}`),
          join(root, home, `packages/part-${other}`),
        )
  for (let object = 0; object < 60; object++)
    write(`${home}/.git/objects/${object % 20}/${object}`, "x")
}
// What is left over when there is little code.
for (let note = writtenReadmes; note < readmes; note++)
  write(`Notes/More/more ${note}.md`, `# More ${note}\n`)

// Two files too large to read by accident; the first takes no room on the disk.
write("Media/recording.mp4", "")
truncateSync(join(root, "Media/recording.mp4"), 3 * 2 ** 30)
write("Notes/archive.md", `# Archive\n\n${`${words(200)}\n\n`.repeat(4000)}`)
for (let sheet = 0; sheet < 20; sheet++)
  write(
    `Sheets/sheet ${sheet}.csv`,
    Array.from(
      { length: 2000 },
      () => `${below(1000)},${words(2)},[[${noteName(below(own))}]]`,
    ).join("\n"),
  )
write(".obsidian/app.json", "{}\n")

console.log(
  `${root}: ${notes} notes, ${media} images and PDFs, ${code} files of code${links > 0 ? ", with links between packages" : ""}`,
)
