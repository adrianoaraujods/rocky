import type { EditorView } from "@codemirror/view"
import type { Client, WorkspaceSettings } from "@rocky/client"
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
  useState,
} from "react"

import type { RegisteredKeybinding } from "../registry.ts"
import { embedText } from "../sheet-embeds.ts"
import {
  isMac,
  pressedShortcut,
  sameShortcut,
  shortcutLabel,
} from "../shortcut-keys.ts"
import type { PickerRequest } from "../use-link-picker.ts"
import { embeds, typstEmbed } from "./inserts.ts"
import { isWritingCommand } from "./items.ts"
import { noteIn } from "./note-input.ts"
import { embedIn, runWriting } from "./run.ts"
import {
  type Writing,
  WritingMenu,
  type WritingMenuRequest,
} from "./writing-menu.tsx"

/**
 * The menu for writing in notes, and its items as commands. What it is given is
 * read when it is used, so the open editors stay as they are.
 */
export function useWriting(host: {
  clientRef: RefObject<Client | undefined>
  settingsRef: RefObject<WorkspaceSettings | undefined>
  keybindings: RefObject<readonly RegisteredKeybinding[]>
  openPicker: (request: PickerRequest) => void
  /** Asks for a template for the note in a view, where that is offered. */
  insertTemplate: RefObject<
    ((view: EditorView, path: string) => void) | undefined
  >
  setNotice: (
    next: string | ((shown: string | undefined) => string | undefined),
  ) => void
}): {
  writing: Writing
  writingMenu: ReactNode
} {
  const [request, setRequest] = useState<WritingMenuRequest>()
  const { clientRef, settingsRef, keybindings, openPicker, setNotice } = host
  const { insertTemplate } = host
  const said = useRef<string>(undefined)
  const [writing] = useState<Writing>(() => {
    const links = () => settingsRef.current?.["markdown.links"]
    function tell(message: string | undefined) {
      const before = said.current
      said.current = message
      if (message !== undefined) setNotice(message)
      else if (before !== undefined)
        setNotice((shown) => (shown === before ? undefined : shown))
    }
    function chooseEmbed(view: EditorView) {
      const note = noteIn(view)
      if (!note?.inVault) return
      const { language, path: from } = note
      openPicker({
        title: "Embed other file",
        headings: false,
        offers: (path) => path !== from && embeds(language, path),
        async pick(path) {
          if (language === "typst")
            return () => embedIn(view, (after) => typstEmbed(path, after))
          const client = clientRef.current
          if (!client) throw new Error("no vault is open")
          const target = await client.linkTarget(from, path)
          return () => embedIn(view, () => embedText(target, links()))
        },
      })
    }
    return {
      commandOf(event) {
        const pressed = pressedShortcut(event)
        // On macOS, Ctrl with a letter edits text.
        if (!pressed || (isMac() && event.ctrlKey && !event.metaKey))
          return undefined
        const runs = keybindings.current.find(
          ({ scope, key }) => scope === "editor" && sameShortcut(key, pressed),
        )?.runs
        return runs !== undefined && isWritingCommand(runs) ? runs : undefined
      },
      run: (command, view) =>
        runWriting(command, view, { links, tell, chooseEmbed }),
      tell,
      openMenu: (view, anchor) => setRequest({ view, anchor }),
      shortcutOf(command) {
        const key = keybindings.current.find(
          ({ runs }) => runs === command,
        )?.key
        return key && shortcutLabel(key)
      },
      insertTemplate() {
        const ask = insertTemplate.current
        return (
          ask &&
          ((view) => {
            const path = noteIn(view)?.path
            if (path !== undefined) ask(view, path)
          })
        )
      },
    }
  })
  const close = useCallback(() => setRequest(undefined), [])
  return {
    writing,
    writingMenu: <WritingMenu request={request} onClose={close} />,
  }
}
