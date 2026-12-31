import type {
  Client,
  ScriptInput,
  ScriptOutcome,
  ScriptQuestion,
  TemplateScriptHost,
  TreeNode,
  WorkspaceSettings,
} from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { BUILT_IN_PLUGINS } from "./plugins.ts"
import { ScriptCommandsSetting } from "./script-commands.tsx"
import { withUnseen } from "./script-dialog.tsx"
import { scriptExtensions } from "./script-files.ts"
import {
  type FilledWith,
  type TemplateScripts,
  TemplateScriptsContext,
  useTemplateScripts,
} from "./template-scripts.tsx"
import { templatesIn } from "./templates.ts"

afterEach(cleanup)

function treeOf(paths: readonly string[], at = ""): TreeNode {
  const inside = at ? `${at}/` : ""
  const names = new Set(
    paths
      .filter((path) => path.startsWith(inside))
      .map((path) => path.slice(inside.length).split("/")[0] ?? ""),
  )
  return {
    name: at.slice(at.lastIndexOf("/") + 1),
    path: at,
    kind: "folder",
    children: [...names].map((name): TreeNode => {
      const path = inside + name
      if (!paths.includes(path)) return treeOf(paths, path)
      const kind = /\.(md|typ)$/.test(name) ? "note" : "file"
      return { name, path, kind, children: [] }
    }),
  }
}

/** The shell: a script runs only once its text of now was approved. */
function device(files: Record<string, string>) {
  const approved = new Set<string>()
  const log: string[] = []
  let commands: Record<string, string> = { ".js": "node" }
  const given: {
    input?: ScriptInput
    /** What a run waits for. */
    until?: Promise<ScriptOutcome>
    /** Has the script that runs ask; gives what withdraws the question. */
    ask?: (question: ScriptQuestion) => () => void
    /** Whether the answers do not get there. */
    refuses?: boolean
  } = {}
  const answer = async (answered: string) => {
    log.push(`answered ${answered}`)
    if (given.refuses) throw new Error("the window is gone")
  }
  const host: TemplateScriptHost = {
    commands: async () => commands,
    async setCommands(next) {
      if (Object.keys(next).some((key) => key.includes("/")))
        throw new Error("that is not an extension")
      commands = next
    },
    run(script, input, onQuestion) {
      const text = files[script] ?? ""
      if (!approved.has(text)) {
        const ask = { text, approval: text, program: "/usr/bin/node" }
        return {
          outcome: Promise.resolve({ status: "ask", ...ask }),
          cancel: async () => {},
        }
      }
      log.push(`ran ${script}: ${text}`)
      given.input = input
      given.ask = (question) => {
        const gone = new AbortController()
        act(() => onQuestion(question, answer, gone.signal))
        return () => act(() => gone.abort())
      }
      const values = { status: "values", values: '{"people":["Ana"]}' } as const
      return {
        outcome: given.until ?? Promise.resolve(values),
        cancel: async () => void log.push("stopped"),
      }
    },
    async approve(approval) {
      log.push(`approved ${approval}`)
      approved.add(approval)
    },
  }
  return { host, log, given, commands: () => commands }
}

const ON: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["markdown", "templates", "template-scripts"],
}
const FILES = {
  "Templates/Meeting.md": "{{ people }}",
  "Templates/Meeting.js": "first",
}
const FILE = { title: "Plan", folder: "Work", path: "Work/Plan.md" }

function setup({
  files = { ...FILES } as Record<string, string>,
  settings = ON,
  desktop = true,
}: {
  files?: Record<string, string>
  settings?: WorkspaceSettings
  desktop?: boolean
} = {}) {
  const shell = device(files)
  const client = {
    tree: async () => treeOf(Object.keys(files)),
  } as unknown as Client
  let scripts: TemplateScripts | undefined
  const given = {
    client,
    vault: { kind: "folder", path: "/vault" } as const,
    settings,
    plugins: BUILT_IN_PLUGINS,
    host: desktop ? shell.host : undefined,
    saveFile: async (path: string) => void shell.log.push(`saved ${path}`),
  }
  function Harness() {
    const made = useTemplateScripts(given)
    scripts = made.scripts
    return (
      <TemplateScriptsContext value={made.scripts}>
        <ScriptCommandsSetting />
        {made.scriptDialog}
      </TemplateScriptsContext>
    )
  }
  render(<Harness />)
  const ask = async (template = "Templates/Meeting.md") => {
    const answer: { filled?: FilledWith; error?: string } = {}
    await act(async () => {
      scripts?.valuesFor(template, FILE).then(
        (filled) => (answer.filled = filled),
        (cause: unknown) => (answer.error = String(cause)),
      )
    })
    return { answer }
  }
  return { ...shell, files, ask, user: userEvent.setup() }
}

const allow = async () => {
  const button = await screen.findByRole("button", { name: "Allow and run" })
  await waitFor(() => expect(button).toHaveProperty("disabled", false))
  return button
}

/** A script that runs until `finish`. */
async function running() {
  const made = setup()
  let finish!: (outcome: ScriptOutcome) => void
  made.given.until = new Promise((resolve) => {
    finish = resolve
  })
  const { answer } = await made.ask()
  await made.user.click(await allow())
  await waitFor(() => expect(made.given.ask).toBeDefined())
  const question = (asked: ScriptQuestion) => made.given.ask?.(asked)
  return { ...made, answer, question, finish }
}

describe("a template's script", () => {
  it("is shown and runs only once it is allowed, and again when it changed", async () => {
    const { ask, user, log, files, given } = setup()
    const first = await ask()
    const dialog = await screen.findByRole("dialog", {
      name: "Let Meeting.js run?",
    })
    expect(dialog.textContent).toContain("first")
    expect(dialog.textContent).toContain("run by /usr/bin/node")
    expect(log).toEqual(["saved Templates/Meeting.js"])
    await user.click(await allow())
    await waitFor(() =>
      expect(first.answer.filled?.values).toBe('{"people":["Ana"]}'),
    )
    expect(log.slice(1)).toEqual([
      "approved first",
      "ran Templates/Meeting.js: first",
    ])
    expect(given.input).toEqual({
      ...FILE,
      type: "markdown",
      today: first.answer.filled?.now.slice(0, 10),
      now: first.answer.filled?.now,
    })

    // The same text does not ask.
    const second = await ask()
    await waitFor(() => expect(second.answer.filled).toBeDefined())
    expect(screen.queryByRole("dialog")).toBeNull()

    files["Templates/Meeting.js"] = "second"
    log.length = 0
    const third = await ask()
    expect((await screen.findByRole("dialog")).textContent).toContain("second")
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(third.answer.error).toContain("cancelled"))
    expect(log).toEqual(["saved Templates/Meeting.js"])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("is not allowed by the click or key that led to the question", async () => {
    const { ask, user, log } = setup()
    await ask()
    await screen.findByRole("dialog")
    expect(
      screen.getByRole("button", { name: "Allow and run" }),
    ).toHaveProperty("disabled", true)
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText("The text of Meeting.js"),
      ),
    )
    await user.keyboard("{Enter}")
    expect(log).toEqual(["saved Templates/Meeting.js"])
  })

  it("is asked about again when it changes while it is shown", async () => {
    const { ask, user, log, files } = setup()
    await ask()
    const button = await allow()
    files["Templates/Meeting.js"] = "other"
    await user.click(button)
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain("other"),
    )
    expect(log.some((line) => line.startsWith("ran"))).toBe(false)
  })

  it("can be stopped while it runs", async () => {
    const { ask, user, log, given } = setup()
    given.until = new Promise(() => {})
    const { answer } = await ask()
    await user.click(await allow())
    await screen.findByRole("dialog", { name: "Running Meeting.js" })
    // One at a time.
    const other = await ask()
    await waitFor(() => expect(other.answer.error).toContain("still running"))
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(answer.error).toContain("cancelled"))
    expect(log.at(-1)).toBe("stopped")
  })

  it("asks the user, one question after the other", async () => {
    const { question, user, log, finish, answer } = await running()
    question({ question: "Who is coming?", default: "Ana" })
    const field = await screen.findByLabelText("Who is coming?")
    expect(screen.getByRole("dialog", { name: "Meeting.js asks" })).toBeTruthy()
    expect(field).toHaveProperty("value", "Ana")
    await waitFor(() => expect(document.activeElement).toBe(field))
    await user.keyboard("Bia, Caio{Enter}")
    expect(log.at(-1)).toBe("answered Bia, Caio")
    // It says that the script runs meanwhile.
    await screen.findByRole("dialog", { name: "Running Meeting.js" })

    question({ question: "Where?", options: ["Home", "Office"] })
    const list = await screen.findByLabelText("Where?")
    expect(list).toHaveProperty("value", "Home")
    await user.selectOptions(list, "Office")
    await user.click(screen.getByRole("button", { name: "Answer" }))
    expect(log.at(-1)).toBe("answered Office")

    question({ question: "Anything else?" })
    const last = await screen.findByLabelText("Anything else?")
    await waitFor(() => expect(document.activeElement).toBe(last))
    await user.keyboard("{Enter}")
    expect(log.at(-1)).toBe("answered ")
    await act(async () => finish({ status: "values", values: "{}" }))
    await waitFor(() => expect(answer.filled?.values).toBe("{}"))
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("is stopped when its question is cancelled", async () => {
    const { question, user, log, answer } = await running()
    question({ question: "Who?" })
    await screen.findByLabelText("Who?")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(answer.error).toContain("cancelled"))
    expect(log.at(-1)).toBe("stopped")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("closes a question that it no longer waits for", async () => {
    const { question, finish, answer } = await running()
    const withdraw = question({ question: "Who?" })
    await screen.findByLabelText("Who?")
    withdraw?.()
    expect(screen.queryByLabelText("Who?")).toBeNull()
    question({ question: "Where?" })
    await screen.findByLabelText("Where?")
    // It ended without the answer.
    await act(async () => finish({ status: "values", values: "{}" }))
    await waitFor(() => expect(answer.filled).toBeDefined())
    expect(screen.queryByRole("dialog")).toBeNull()
    question({ question: "Late?" })
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("is stopped, with the reason, when an answer can't reach it", async () => {
    const { question, user, log, given, answer } = await running()
    given.refuses = true
    question({ question: "Who?" })
    const field = await screen.findByLabelText("Who?")
    await waitFor(() => expect(document.activeElement).toBe(field))
    await user.keyboard("Ana{Enter}")
    await waitFor(() => expect(answer.error).toContain("the window is gone"))
    expect(log.at(-1)).toBe("stopped")
  })

  it("never runs while the plugin is off", async () => {
    const off = { ...ON, enabledPlugins: ["templates"] }
    const { ask, log } = setup({ settings: off })
    const { answer } = await ask()
    await waitFor(() => expect(answer.filled).toBeDefined())
    expect(answer.filled?.values).toBeUndefined()
    expect(log).toEqual([])
    expect(screen.queryByText("Template scripts")).toBeNull()
  })

  it("needs the desktop app, whatever its language", async () => {
    for (const script of ["Meeting.js", "Meeting.py"]) {
      const { ask, log } = setup({
        desktop: false,
        files: { "T/Meeting.md": "", [`T/${script}`]: "" },
      })
      const { answer } = await ask("T/Meeting.md")
      await waitFor(() => expect(answer.error).toContain("only in the desktop"))
      expect(answer.error).toContain(script)
      expect(log).toEqual([])
      cleanup()
    }
  })

  it("is one: two are named and neither runs", async () => {
    const files = { ...FILES, "Templates/Meeting.py": "" }
    const { ask, log } = setup({ files })
    const { answer } = await ask()
    await waitFor(() =>
      expect(answer.error).toContain("Meeting.js and Meeting.py"),
    )
    expect(log).toEqual([])
  })

  it("is only what has the template's name, next to it", async () => {
    const files = {
      "T/Meeting.md": "",
      "T/Other.js": "",
      "T/Meeting/Meeting.js": "",
      "Meeting.js": "",
      "T/Meeting.csv": "",
    }
    const { ask } = setup({ files })
    const { answer } = await ask("T/Meeting.md")
    await waitFor(() => expect(answer.filled).toBeDefined())
  })
})

it("scripts are not listed as templates, but a lone program is one", () => {
  const paths = ["T/A.md", "T/A.js", "T/B.py", "T/C.csv", "T/C.tcl"]
  const listed = (extensions?: ReadonlySet<string>) =>
    templatesIn(treeOf(paths), "T", extensions).map(({ name }) => name)
  expect(listed(scriptExtensions({ ".tcl": "tclsh" }))).toEqual([
    "A.md",
    "B.py",
    "C.csv",
  ])
  expect(listed(scriptExtensions())).toContain("C.tcl")
  expect(listed()).toHaveLength(paths.length)
})

it("shows what a script hides from the eye", () => {
  const text = "a\u202eb\u200bc\rd\u2028e\u3164f\u{e0041}g"
  expect(withUnseen(text)).toBe(
    "a⟨U+202E⟩b⟨U+200B⟩c⟨U+000D⟩d⟨U+2028⟩e⟨U+3164⟩f⟨U+E0041⟩g",
  )
  const plain = "não\r\n\tça 日本 👍\n"
  expect(withUnseen(plain)).toBe(plain)
})

it("the commands are set for this device", async () => {
  const { user, commands } = setup()
  const add = async (extension: string, command: string) => {
    await user.type(await screen.findByLabelText("Extension to add"), extension)
    await user.type(screen.getByLabelText("Its command"), command)
    await user.click(screen.getByRole("button", { name: "Add" }))
  }
  await add("PY", "python3 -u")
  await waitFor(() =>
    expect(commands()).toEqual({ ".js": "node", ".py": "python3 -u" }),
  )
  const node = await screen.findByLabelText("Command for .js")
  await user.clear(node)
  await user.type(node, "/opt/node{Enter}")
  await waitFor(() => expect(commands()[".js"]).toBe("/opt/node"))
  await user.click(screen.getByRole("button", { name: "Remove .py" }))
  await waitFor(() => expect(Object.keys(commands())).toEqual([".js"]))
  await add("a/b", "x")
  expect((await screen.findByRole("alert")).textContent).toContain(
    "not an extension",
  )
})
