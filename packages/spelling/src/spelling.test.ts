/**
 * Spelling as the app uses it: `createSpelling` over a message port to the code
 * the worker runs, with the real wasm. The dictionaries are small ones, given
 * in place of the network's.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, it, vi } from "vitest"

import * as wasm from "../wasm/rocky_spelling.js"
import { createSpelling } from "./client.ts"
import type { Dictionary } from "./dictionaries.ts"
import { type DictionaryFiles, serveSpelling } from "./serve.ts"

wasm.initSync({
  module: readFileSync(
    resolve(import.meta.dirname, "../wasm/rocky_spelling_bg.wasm"),
  ),
})

const files: Record<string, string> = {
  "en.aff": "SET UTF-8\nTRY ntehod'\n",
  "en.dic": "3\nnote\nthe\ndon't\n",
  "pt.aff": "SET UTF-8\nTRY anot\nMAP 2\nMAP aãAÃ\nMAP cçCÇ\n",
  "pt.dic": "3\nnota\nação\nguarda-chuva\n",
}
const file = (url: string) => ({
  url,
  sha256: createHash("sha256")
    .update(files[url] ?? "")
    .digest("hex"),
})
const dictionary = (id: string): Dictionary => ({
  id,
  name: id,
  licence: "MIT",
  source: "https://example.com",
  megabytes: 1,
  aff: file(`${id}.aff`),
  dic: file(`${id}.dic`),
})

function setUp({
  served = files,
  kept = new Map<string, DictionaryFiles>(),
} = {}) {
  const network = { served, online: true }
  const fetch = vi.fn<(url: string) => Promise<Response>>(async (url) => {
    if (!network.online) throw new TypeError("Failed to fetch")
    const text = network.served[url]
    return new Response(text, { status: text === undefined ? 404 : 200 })
  })
  const dictionaries = ["en", "pt"].map(dictionary)
  const spelling = createSpelling(() => {
    const { port1, port2 } = new MessageChannel()
    serveSpelling(port2, {
      load: async () => wasm,
      dictionaries,
      store: {
        get: async (language) => kept.get(language),
        put: async (language, got) => void kept.set(language, got),
      },
      fetch,
    })
    return port1
  }, dictionaries)
  const settled = () =>
    vi.waitFor(() =>
      expect(spelling.chosen().map(({ state }) => state)).not.toContain(
        "loading",
      ),
    )
  /** Those of `words` that are wrong. */
  const wrong = async (...words: string[]) => {
    await spelling.check(words)
    return words.filter((word) => spelling.isWrong(word))
  }
  return { spelling, network, fetch, kept, settled, wrong }
}

it("finds the words that no chosen language has", async () => {
  const { spelling, settled, wrong } = setUp()
  spelling.choose(["en", "pt"])
  await settled()

  expect(
    await wrong("note", "nota", "ação", "don’t", "guarda-chuva", "noet"),
  ).toEqual(["noet"])
})

it("knows at once what is wrong as a language is turned off", async () => {
  const { spelling, settled, wrong } = setUp()
  spelling.choose(["en", "pt"])
  await settled()
  expect(await wrong("note", "nota")).toEqual([])

  spelling.choose(["en"])
  expect(spelling.isWrong("nota")).toBe(true)
  expect(spelling.isWrong("note")).toBe(false)

  spelling.choose([])
  expect(spelling.isReady()).toBe(false)
  expect(spelling.isWrong("nota")).toBeUndefined()
})

it("downloads a dictionary once for the device", async () => {
  const first = setUp()
  first.spelling.choose(["en"])
  await first.settled()
  expect(first.fetch).toHaveBeenCalledTimes(2)

  const later = setUp({ kept: first.kept })
  later.network.online = false
  later.spelling.choose(["en"])
  await later.settled()
  expect(await later.wrong("the", "teh")).toEqual(["teh"])
  expect(later.fetch).not.toHaveBeenCalled()
})

it("calls no word wrong while a chosen language is missing, and says why", async () => {
  const { spelling, network, settled, wrong } = setUp()
  spelling.choose(["en"])
  await settled()
  network.online = false
  spelling.choose(["en", "pt"])
  await settled()

  expect(spelling.chosen()).toEqual([
    { id: "en", state: "ready", problem: undefined },
    {
      id: "pt",
      state: "failed",
      problem: "there is no connection to where it is",
    },
  ])
  expect(await wrong("nota", "noet")).toEqual([])

  network.online = true
  spelling.retry()
  await settled()
  expect(await wrong("nota", "noet")).toEqual(["noet"])
})

it("refuses a file that is not the one pinned", async () => {
  const { spelling, settled, kept } = setUp({
    served: { ...files, "en.dic": "1\nteh\n" },
  })
  spelling.choose(["en"])
  await settled()

  expect(spelling.chosen()[0]?.problem).toMatch(/not the file Rocky expects/)
  expect(kept.size).toBe(0)
})

it("keeps a language it has no dictionary for as one that failed", async () => {
  const { spelling, settled } = setUp()
  spelling.choose(["tlh"])
  await settled()
  expect(spelling.chosen()[0]?.problem).toMatch(/does not have it/)
})

it("can turn a language off and on again while it loads", async () => {
  const { spelling, settled, wrong } = setUp()
  spelling.choose(["en"])
  spelling.choose([])
  spelling.choose(["en"])
  await settled()
  expect(await wrong("the", "teh")).toEqual(["teh"])
})

it("takes the user's own words for right, with a capital if they have none", async () => {
  const { spelling, settled, wrong } = setUp()
  spelling.choose(["en"])
  await settled()
  const words = ["typst", "Typst", "TYPST", "Rocky", "rocky", "ROCKY", "d’água"]
  expect(await wrong(...words)).toEqual(words)

  const changed = vi.fn<() => void>()
  spelling.subscribe(changed)
  // As another program may write them.
  spelling.setWords(["typst", "Rocky", "d'água".normalize("NFD")])
  expect(changed).toHaveBeenCalledOnce()
  expect(await wrong(...words)).toEqual(["rocky", "ROCKY"])

  spelling.setWords([])
  expect(await wrong(...words)).toEqual(words)
})

it("suggests what the chosen languages have, the likeliest first", async () => {
  const { spelling, settled } = setUp()
  spelling.choose(["en", "pt"])
  await settled()
  expect(await spelling.suggest("noet")).toEqual(["note", "nota"])
  expect(await spelling.suggest("acao")).toEqual(["ação"])
  expect(await spelling.suggest("Dont")).toContain("Don't")
  expect(await spelling.suggest("dn’t")).toContain("don’t")
  expect(await spelling.suggest("xkcdwq")).toEqual([])
})
