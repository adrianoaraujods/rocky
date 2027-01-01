import type { Client } from "@rocky/client"
import { type ReactNode, type RefObject, useState } from "react"

import type { copyPath } from "./copy-path.ts"
import { withChanges } from "./frame-file.ts"
import { IconDialog } from "./icon-dialog.tsx"
import { useIconOf } from "./note-icons.tsx"
import { noteNameOf } from "./paths.ts"
import type { RegisteredDocumentType } from "./plugins.ts"
import { messageOf } from "./tab-state.tsx"
import type { ChangeOf } from "./text-merge.ts"
import { readVaultText } from "./vault-text.ts"

type Files = Pick<
  Client,
  "readFile" | "writeFile" | "readProperties" | "writeProperties"
>

/** What changes the icon of a note, for any menu with its items. */
export type IconActions = {
  /** Whether the file at `path` has properties, and so an icon of its own. */
  hasIcon: (path: string) => boolean
  /** Asks for the icon of the note at `path`; the focus then goes to `opener`. */
  changeIcon: (path: string, opener?: HTMLElement) => void
}

/**
 * Sets the `icon` property of the note at `path`, and nothing else in its file.
 * Fails when its properties cannot be read in full, as the panel has it.
 */
async function writeIcon(
  client: Files,
  path: string,
  documentType: string | undefined,
  icon: string,
) {
  const text = await readVaultText(client, path)
  const { properties, error } = await client.readProperties(text, documentType)
  // A drawing has no source view to fix them in.
  if (error && (documentType !== "drawing" || properties.length === 0))
    throw new Error(`its properties could not be read: ${error.message}`)
  await client.writeFile(
    path,
    await client.writeProperties(
      text,
      withChanges(properties, new Map([["icon", icon]])),
      documentType,
    ),
  )
}

/** Changes the icons of notes, with the dialog that asks for one. */
export function useChangeIcon({
  client,
  typeOf,
  saveFile,
  whileMoving,
  rewritten,
  visit,
  setNotice,
}: {
  client: Files | undefined
  /** The document type of the file at `path`; Typst notes have none. */
  typeOf: (path: string) => RegisteredDocumentType | undefined
  /** Saves what is typed in the file; fails when an edit cannot be saved. */
  saveFile: (path: string) => Promise<void>
  /** Runs what writes in a file, and has the open tabs take that. */
  whileMoving: <T>(path: string, run: () => Promise<T>) => Promise<T>
  /** Called meanwhile with what was written in. */
  rewritten: (path: string, of: ChangeOf) => void
  /** Which opening of a vault this is: another one once the vault was left. */
  visit: RefObject<number>
  setNotice: Parameters<typeof copyPath>[2]
}): IconActions & { iconDialog: ReactNode } {
  const [asked, setAsked] = useState<{ path: string; opener?: HTMLElement }>()

  async function change(path: string, icon: string) {
    const failed = `The icon of ${path} could not be changed: `
    const vault = visit.current
    const left = () => visit.current !== vault
    try {
      if (!client) throw new Error("no vault is open")
      await saveFile(path)
      await whileMoving(path, async () => {
        // The next vault may have a file at this path too.
        if (left()) return
        await writeIcon(client, path, typeOf(path)?.id, icon)
        rewritten(path, "edits")
      })
      setNotice((shown) => (shown?.startsWith(failed) ? undefined : shown))
    } catch (cause) {
      if (!left()) setNotice(failed + messageOf(cause))
    }
  }

  return {
    hasIcon(path) {
      if (/[^/]\.typ$/.test(path)) return true
      const type = typeOf(path)
      // Notes are known by their extension as it is written.
      return !!type?.note && type.extensions.some((end) => path.endsWith(end))
    },
    changeIcon: (path, opener) => setAsked({ path, opener }),
    iconDialog: asked && (
      <NoteIconDialog
        {...asked}
        onClose={() => setAsked(undefined)}
        onPick={(icon) => void change(asked.path, icon)}
      />
    ),
  }
}

function NoteIconDialog({
  path,
  opener,
  onClose,
  onPick,
}: {
  path: string
  opener?: HTMLElement
  onClose: () => void
  onPick: (icon: string) => void
}) {
  return (
    <IconDialog
      title={`Change the icon of ${noteNameOf(path)}`}
      value={useIconOf(path)}
      finalFocus={() => (opener?.isConnected ? opener : true)}
      onClose={onClose}
      onPick={onPick}
    />
  )
}
