import type {
  Client,
  ScriptOutcome,
  TemplateScriptHost,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import {
  createContext,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { type PluginManifest, pluginEnabled } from "./plugins.ts"
import { ScriptDialog, type ScriptShown } from "./script-dialog.tsx"
import {
  scriptExtensions,
  scriptsOf,
  TEMPLATE_SCRIPTS_PLUGIN_ID,
} from "./script-files.ts"
import { localTime, typeOfTemplate } from "./templates.ts"

/** What a template is filled in with, besides the file's name. */
export type FilledWith = {
  /** The user's local time. */
  now: string
  /** The JSON object its script printed. */
  values?: string
}

/** The file that a template is for, as its script is told of it. */
export type FileToFill = { title: string; folder: string; path: string }

/** The user did not let a script run, or stopped it: nothing more to say. */
export class ScriptCancelled extends Error {
  constructor() {
    super("The script was cancelled")
    this.name = "ScriptCancelled"
  }
}

export type TemplateScripts = {
  /** The extensions of scripts; none while the plugin is off. */
  extensions?: ReadonlySet<string>
  /**
   * What `template` is filled in with. When it has a script, that runs first,
   * once the user has approved its text. Fails when there are no values, with
   * `ScriptCancelled` when the user wants none.
   */
  valuesFor(template: string, file: FileToFill): Promise<FilledWith>
  /** The command for each extension on this device; none where none can run. */
  commands?: Readonly<Record<string, string>>
  setCommands(commands: Record<string, string>): Promise<void>
}

export const plainValues = async (): Promise<FilledWith> => ({
  now: localTime(new Date()),
})

export const TemplateScriptsContext = createContext<TemplateScripts>({
  valuesFor: plainValues,
  setCommands: async () => {},
})

/** How long a script runs before the user is told that it does. */
const TELL_AFTER_MS = 300

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** Runs the scripts of templates (ADR-0042), asking the user first. */
export function useTemplateScripts(given: {
  client: Client | undefined
  vault: VaultRef | undefined
  settings: WorkspaceSettings | undefined
  plugins: readonly PluginManifest[]
  /** Runs them; only the desktop has one. */
  host: TemplateScriptHost | undefined
  /** Saves the edits to the file at a path; fails when it cannot. */
  saveFile: (path: string) => Promise<void>
}): { scripts: TemplateScripts; scriptDialog: ReactNode } {
  const { host, settings } = given
  const latest = useRef(given)
  useEffect(() => {
    latest.current = given
  })
  const [commands, setCommands] = useState<Record<string, string>>()
  const [shown, setShown] = useState<ScriptShown>()
  /** One at a time: each may need its dialog. */
  const running = useRef(false)

  useEffect(() => {
    let current = true
    host?.commands().then(
      (known) => current && setCommands(known),
      // Asked for again as a script is to run, which then says why.
      () => {},
    )
    return () => {
      current = false
    }
  }, [host])

  const isOn = isEnabled(settings)
  const scripts = useMemo((): TemplateScripts => {
    /** Has the user look at the script; false when it must not run. */
    const ask = (
      script: string,
      { text, program }: Extract<ScriptOutcome, { status: "ask" }>,
    ) =>
      new Promise<boolean>((resolve) => {
        const answer = (allowed: boolean) => {
          setShown(undefined)
          resolve(allowed)
        }
        setShown({ asks: { text, program, answer }, script })
      })

    /** Runs it once, showing what it asks, and that it runs when that takes a
     * while. */
    async function attempt(
      from: TemplateScriptHost,
      script: string,
      input: Parameters<TemplateScriptHost["run"]>[1],
    ) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let ended = false
      let questions = 0
      try {
        return await new Promise<ScriptOutcome>((resolve, reject) => {
          const cancel = () =>
            void run
              .cancel()
              .then(() => resolve({ status: "cancelled" }), reject)
          const tellLater = () => {
            clearTimeout(timer)
            timer = setTimeout(
              () => setShown({ script, cancel }),
              TELL_AFTER_MS,
            )
          }
          const run = from.run(script, input, (asked, send, signal) => {
            // The outcome and the questions come on ways of their own.
            if (ended || signal.aborted) return
            clearTimeout(timer)
            let open = true
            /** Closes it; false when it was. */
            const close = () => {
              if (ended || !open) return false
              open = false
              setShown(undefined)
              tellLater()
              return true
            }
            const answer = (text: string) => {
              if (!close()) return
              send(text).catch((cause: unknown) => {
                reject(cause)
                // It would wait for the answer for good.
                run.cancel().catch(() => {})
              })
            }
            signal.addEventListener("abort", close)
            const id = ++questions
            setShown({ script, cancel, question: { ...asked, id, answer } })
          })
          run.outcome.then(resolve, reject)
          tellLater()
        })
      } finally {
        ended = true
        clearTimeout(timer)
        setShown(undefined)
      }
    }

    async function valuesFor(template: string, file: FileToFill) {
      const { client, host: from, vault, saveFile, plugins } = latest.current
      if (!client) return plainValues()
      const saved = latest.current.settings ?? (await client.readSettings())
      if (!isEnabled(saved)) return plainValues()
      const known = scriptExtensions(await from?.commands())
      const [script, ...others] = scriptsOf(
        await client.tree(),
        template,
        known,
      )
      if (!script) return plainValues()
      const name = nameOf(template)
      if (others.length > 0)
        throw new Error(
          `${name} has more than one script: ${[script, ...others].map(nameOf).join(" and ")}. A template can have one.`,
        )
      if (!from || vault?.kind === "server")
        throw new Error(
          `${name} has a script, ${nameOf(script)}, which runs only in the desktop app, in a vault on that device.`,
        )
      if (running.current)
        throw new Error("The script of another template is still running.")
      running.current = true
      try {
        // It runs as it is on the disk.
        await saveFile(script)
        const type = typeOfTemplate(
          { path: template, name, note: false },
          plugins,
          saved,
        ).id
        for (;;) {
          const now = localTime(new Date())
          const today = now.slice(0, 10)
          const outcome = await attempt(from, script, {
            ...file,
            type,
            today,
            now,
          })
          if (outcome.status === "values")
            return { now, values: outcome.values }
          if (outcome.status === "cancelled" || !(await ask(script, outcome)))
            throw new ScriptCancelled()
          await from.approve(outcome.approval)
          // It is read again, and asked for again if it changed meanwhile.
        }
      } finally {
        running.current = false
      }
    }

    return {
      extensions: isOn ? scriptExtensions(commands) : undefined,
      valuesFor,
      commands: isOn ? commands : undefined,
      async setCommands(next) {
        await host?.setCommands(next)
        setCommands(next)
      },
    }
  }, [host, isOn, commands])

  return {
    scripts,
    scriptDialog: shown && <ScriptDialog {...shown} />,
  }
}

const isEnabled = (settings: WorkspaceSettings | undefined) =>
  settings !== undefined &&
  pluginEnabled(settings.enabledPlugins, TEMPLATE_SCRIPTS_PLUGIN_ID)
