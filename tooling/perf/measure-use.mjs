#!/usr/bin/env node
// Measures what a person does in the desktop app with a vault, on Linux.
//
//   node tooling/perf/measure-use.mjs <vault> [--runs 3] [--only <text>]
//     [--app <binary>] [--memory 9] [--profile <file>]
//
// Needs what measure-desktop.mjs does. It makes files to work on in a folder of
// its own in the vault, `Projects/0 measured`, and removes it at the end. For
// each step it prints, in ms and as the median of the runs, the time until its
// result is drawn and the longest the page drew nothing meanwhile and in the
// second after. `--only` takes the steps whose name has the text in it, and
// those that they need first; `--profile` writes where the page's time went in
// them, in the last run.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { deflateSync } from "node:zlib"

import {
  APP,
  median,
  PRESS,
  saveProfile,
  sleep,
  startApp,
  startProfile,
  TYPE,
  undo,
} from "./desktop-app.mjs"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "3" },
    only: { type: "string", default: "" },
    app: { type: "string", default: APP },
    memory: { type: "string", default: "9" },
    profile: { type: "string" },
  },
})
const vault = positionals[0] && resolve(positionals[0])
if (!vault || !existsSync(join(vault, "Projects"))) {
  console.error("usage: measure-use.mjs <vault with Projects> [options]")
  process.exit(2)
}
const HOME = "Projects/0 measured"
const own = join(vault, HOME)
if (existsSync(own)) {
  console.error(`${own} is there already`)
  process.exit(2)
}
undo.add(() => rmSync(own, { recursive: true, force: true }))

/** A PDF of `count` pages, with a few hundred words on each. */
function pdf(count) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, at) => `${4 + at * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  for (let at = 0; at < count; at++) {
    const lines = Array.from(
      { length: 50 },
      (_, line) =>
        `(Page ${at + 1} line ${line} of a long report about rivers) Tj T*`,
    )
    const text = `BT /F1 11 Tf 13 TL 60 780 Td ${lines.join("\n")} ET`
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + at * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    )
  }
  let file = "%PDF-1.4\n"
  const places = objects.map((object, at) => {
    const place = file.length
    file += `${at + 1} 0 obj\n${object}\nendobj\n`
    return `${String(place).padStart(10, "0")} 00000 n \n`
  })
  return `${file}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`
}

/** A PNG of `width` by `height`. */
function png(width, height) {
  const table = Array.from({ length: 256 }, (_, at) => {
    let value = at
    for (let bit = 0; bit < 8; bit++)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    return value >>> 0
  })
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data])
    let crc = 0xffffffff
    for (const byte of body) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8)
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const pixels = Buffer.alloc((width * 3 + 1) * height)
  for (let at = 0; at < pixels.length; at++)
    pixels[at] = at % (width * 3 + 1) ? (at * 7 + (at >> 9)) & 255 : 0
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels, { level: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

const code = (at) =>
  `export function part${at}(value) {\n  return value + ${at} // "text"\n}\n`

/** A part of a change log. */
const change = (at) =>
  `## Version ${at}\n\n- **core:** change ${at} to the [river](https://example.com/${at}) and \`part${at}\`\n- fix a *bank* that broke in ${at}\n\n`

function makeFiles() {
  mkdirSync(join(own, "target"), { recursive: true })
  const write = (name, text) => writeFileSync(join(own, name), text)
  write("big.js", Array.from({ length: 15_000 }, (_, at) => code(at)).join(""))
  write(
    "min.js",
    Array.from(
      { length: 40_000 },
      (_, at) => `function a${at}(b){return b+${at}+"text"}`,
    ).join(";"),
  )
  write("report.pdf", pdf(500))
  write("photo.png", png(8000, 6000))
  const links = Array.from(
    { length: 2000 },
    (_, at) => `Line ${at} is about [[target ${at}]] and [text](small.md).\n`,
  )
  write("links.md", `# Links\n\nBegin here.\n\n${links.join("\n")}`)
  write(
    "changes.md",
    `# Changes\n\nAll of them.\n\n${Array.from({ length: 8000 }, (_, at) => change(at)).join("")}`,
  )
  write("small.md", "# Small\n\nA small note.\n")
  write("other.md", "# Other\n\nAnother small note.\n")
  write("alone.md", "One.\n")
  write("target/in.md", "In.\n")
  for (let folder = 0; folder < 50; folder++) {
    mkdirSync(join(own, "large", `part ${folder}`), { recursive: true })
    for (let at = 0; at < 100; at++)
      write(`large/part ${folder}/file ${at}.js`, code(at))
  }
}

/** What the steps use in the page. */
const PAGE = `(() => {
  const row = (path) => document.querySelector('[data-row="' + CSS.escape("${HOME}/" + path) + '"]')
  const button = (label) => [...document.querySelectorAll("button,[role=tab]")].find((one) => one.getAttribute("aria-label")?.startsWith(label) || one.textContent.trim() === label)
  const press = (at, key) => { at.focus(); at.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })) }
  const type = (input, text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
  const name = (label, text) => {
    const input = document.querySelector('input[aria-label^="' + label + '"]')
    type(input, text)
    input.form.requestSubmit()
  }
  const drag = (from, to) => {
    const dataTransfer = new DataTransfer()
    const send = (at, type) => at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    send(from, "dragstart")
    return new Promise((done) => setTimeout(() => {
      send(to, "dragenter"); send(to, "dragover"); send(to, "drop"); send(from, "dragend"); done()
    }, 50))
  }
  // The dialog that asks about links stands in the way of a rename or move.
  const answer = () => { const yes = button("Update links"); if (yes) yes.click() }
  const text = (part) => [...document.querySelectorAll(".cm-content")].some((one) => one.checkVisibility() && one.textContent.includes(part))
  const picture = (selector) => [...document.querySelectorAll(selector)].some((one) => one.checkVisibility() && one.getBoundingClientRect().width > 50)
  const tree = () => document.querySelector("[role=tree]").closest("nav")
  window.used = { row, button, press, type, name, drag, answer, text, picture, tree }
  window.step = (act, done) => {
    const from = performance.now()
    let last = from, frozen = 0, end
    const result = window.stepped = {}
    const frame = () => {
      const now = performance.now()
      frozen = Math.max(frozen, now - last)
      last = now
      if (end === undefined) {
        try { if (done()) { end = now; result.took = Math.round(end - from) } } catch {}
      } else if (now - end > 1000) { result.frozen = Math.round(frozen); return }
      requestAnimationFrame(frame)
    }
    try { act() } catch (error) { result.failed = String(error) }
    requestAnimationFrame(frame)
  }
})()`

const QUICK = `document.querySelector('[aria-label="Quick open results"]')`
/** The whole answer to a search is there: what is marked, or that nothing is. */
const FOUND = (query) => `(() => {
  const input = document.querySelector('input[aria-label="Search notes"]')
  const marked = document.querySelector('[aria-label="Search results"] mark')
  return input.value === "${query}" && (marked?.textContent.toLowerCase() === "${query}" || document.body.textContent.includes("No notes match “${query}”"))
})()`
const open = (path) => `used.row(${JSON.stringify(path)}).click()`
const shows = (text) => `used.text(${JSON.stringify(text)})`

/** What is done, and what shows its result; `needed` by those after it. */
const STEPS = [
  {
    name: "open the folder",
    act: `document.querySelector('[data-row="Projects"]').click()`,
    done: `!!used.row("")||!!document.querySelector('[data-row="${HOME}"]')`,
    needed: true,
  },
  {
    name: "open its folder",
    act: `document.querySelector('[data-row="${HOME}"]').click()`,
    done: `!!used.row("large")`,
    needed: true,
  },
  {
    name: "open a note",
    act: open("small.md"),
    done: shows("A small note"),
    needed: true,
  },
  {
    name: "quick open",
    act: PRESS("o", true),
    done: `!!${QUICK}?.children.length && !document.body.textContent.includes("Loading titles")`,
  },
  {
    name: "quick open: first key",
    act: TYPE("Filter notes", "r"),
    done: `!!${QUICK}?.querySelector("mark")`,
  },
  {
    name: "quick open: a word",
    act: TYPE("Filter notes", "river 1"),
    done: `!!${QUICK}?.querySelector("mark")`,
  },
  { name: "quick open: close", act: PRESS("Escape"), done: `!${QUICK}` },
  {
    name: "open a note of 2,000 links",
    act: open("links.md"),
    done: shows("Begin here"),
  },
  {
    name: "type in it",
    act: `{ const view = [...document.querySelectorAll(".cm-content")].find((one) => one.checkVisibility()); view.focus(); document.execCommand("insertText", false, "zzyx") }`,
    done: shows("zzyx"),
  },
  {
    name: "open a note of 1 MB",
    act: open("changes.md"),
    done: shows("All of them"),
  },
  {
    name: "type in the 1 MB",
    act: `{ const view = [...document.querySelectorAll(".cm-content")].find((one) => one.checkVisibility()); view.focus(); document.execCommand("insertText", false, "zzyx") }`,
    done: shows("zzyx"),
  },
  {
    name: "open code, 45,000 lines",
    act: open("big.js"),
    done: shows("part0"),
  },
  {
    name: "open a script of one line",
    act: open("min.js"),
    done: shows("a0(b)"),
  },
  {
    name: "type in the script",
    act: `{ const view = [...document.querySelectorAll(".cm-content")].find((one) => one.checkVisibility()); view.focus(); document.execCommand("insertText", false, "zzyx") }`,
    done: shows("zzyx"),
  },
  {
    name: "open a PDF of 500 pages",
    act: open("report.pdf"),
    done: `used.picture("canvas")`,
  },
  {
    name: "open a picture of 48 MP",
    act: open("photo.png"),
    done: `[...document.querySelectorAll("img")].some((one) => one.checkVisibility() && one.complete && one.naturalWidth > 5000)`,
  },
  {
    name: "back to the note",
    act: open("small.md"),
    done: shows("A small note"),
  },
  {
    name: "another note",
    act: open("other.md"),
    done: shows("Another small note"),
  },
  {
    name: "make a folder",
    act: `used.button("New folder").click()`,
    done: `!!document.querySelector('input[aria-label="Folder name"]')`,
  },
  {
    name: "make a folder: name it",
    act: `used.name("Folder name", "made")`,
    done: `!!used.row("made")`,
  },
  {
    name: "rename a note",
    act: `used.press(used.row("alone.md"), "F2")`,
    done: `!!document.querySelector('input[aria-label^="New name for"]')`,
  },
  {
    name: "rename a note: name it",
    act: `used.name("New name for", "only")`,
    done: `!!used.row("only.md")`,
  },
  {
    name: "rename a folder of 5,000",
    act: `used.press(used.row("large"), "F2")`,
    done: `!!document.querySelector('input[aria-label^="New name for"]')`,
  },
  {
    name: "rename a folder: name it",
    act: `used.name("New name for", "larger")`,
    done: `!!used.row("larger")`,
  },
  {
    name: "move a note",
    act: `used.drag(used.row("only.md"), used.row("target"))`,
    done: `!used.row("only.md")`,
  },
  {
    name: "move a folder of 5,000",
    act: `used.drag(used.row("larger"), used.row("target"))`,
    done: `!used.row("larger")`,
  },
  {
    name: "delete a note",
    act: `used.press(used.row("other.md"), "Delete")`,
    done: `!used.row("other.md")`,
  },
  {
    name: "delete a folder of 5,000",
    act: `used.press(used.row("target"), "Delete")`,
    done: `!used.row("target")`,
  },
  {
    name: "search opens",
    act: `used.button("Search").click()`,
    done: `!!document.querySelector('input[aria-label="Search notes"]')`,
    needed: "search",
  },
  {
    name: "search for a letter",
    act: TYPE("Search notes", "e"),
    done: FOUND("e"),
  },
  {
    name: "search for a rare word",
    act: TYPE("Search notes", "zzyx"),
    done: FOUND("zzyx"),
  },
  {
    name: "files again",
    act: `used.button("Files").click()`,
    done: `!!document.querySelector("[role=tree]")`,
    needed: "search",
  },
  {
    name: "collapse all",
    act: `used.button("Collapse all").click()`,
    done: `!!used.button("Expand all")`,
  },
  {
    name: "expand all",
    act: `used.button("Expand all").click()`,
    done: `!!used.button("Collapse all")`,
  },
  {
    name: "scroll far",
    act: `used.tree().scrollTop = used.tree().scrollHeight / 2`,
    done: `(() => { const box = used.tree().getBoundingClientRect(); return !!document.elementFromPoint(box.left + 60, box.top + box.height / 2)?.closest("[role=treeitem]") })()`,
  },
]
const { only } = values
const steps = STEPS.filter(
  ({ name, needed }) =>
    name.includes(only) || needed === true || (needed && only.includes(needed)),
)

const all = new Map(steps.map(({ name }) => [name, []]))
let failed = false
for (let run = 0; run < Number(values.runs); run++) {
  rmSync(own, { recursive: true, force: true })
  makeFiles()
  const app = await startApp(resolve(values.app), vault, {
    memory: Number(values.memory),
  })
  try {
    const page = await app.connect(() => app.since() > 60_000)
    while (
      !(await page.evaluate(
        `!!document.querySelector('[data-row="Projects"]')`,
      ))
    )
      if (app.early.died || app.since() > 60_000) throw new Error("no tree")
      else await sleep(50)
    await page.evaluate(PAGE)
    // The notes are read, and the first sweep is over.
    await sleep(3000)
    let profiled = false
    for (const { name, needed, act, done } of steps) {
      if (values.profile && !needed && !profiled) {
        await startProfile(page)
        profiled = true
      }
      const result = await measured(app, page, act, done)
      all.get(name).push(result)
      if (result.failed) {
        failed = true
        console.error(`${name}: ${result.failed}`)
        if (app.early.died) break
      }
    }
    if (profiled) await saveProfile(page, values.profile)
    console.log(`run ${run + 1}: most memory`, JSON.stringify(app.most))
  } catch (error) {
    failed = true
    console.error(String(error), app.early.died ?? "", app.output().slice(-500))
  } finally {
    await app.stop()
  }
}
console.log("\n  time  freeze  step")
for (const [name, results] of all) {
  const fine = results.filter(({ failed: not }) => !not)
  const of = (key) =>
    String(fine.length ? median(fine.map((one) => one[key])) : "-")
  console.log(`${of("took").padStart(6)}${of("frozen").padStart(8)}  ${name}`)
}
process.exit(failed ? 1 : 0)

/** Does `act` in the page, and gives what it took. */
async function measured(app, page, act, done) {
  // A question about links that a rename or move asks is answered at once.
  const started = await Promise.race([
    page.evaluate(
      `(step(() => { ${act} }, () => { used.answer(); return ${done} }), 1)`,
    ),
    sleep(40_000),
  ])
  if (!started) return { failed: "the page does not answer" }
  for (const from = Date.now(); Date.now() - from < 40_000; ) {
    if (app.early.died) return { failed: app.early.died }
    const result = await Promise.race([
      page.evaluate("JSON.stringify(stepped)"),
      sleep(40_000),
    ])
    const { failed: error, frozen, took } = JSON.parse(result ?? "{}")
    if (error) return { failed: error }
    if (frozen !== undefined) return { took, frozen }
    await sleep(100)
  }
  return { failed: "did not happen" }
}
