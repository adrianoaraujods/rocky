import { EditorView } from "@codemirror/view"
import type { Client, NoteProperties, Property } from "@rocky/client"
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { CodeTab } from "./code-tab.tsx"
import type { OpenedPluginFile } from "./layout.ts"
import type { LinkPickerController } from "@rocky/editor"
import { PropertiesPanel } from "./properties-panel.tsx"
import { smallestChange } from "./text-change.ts"
import { readVaultText } from "./vault-text.ts"

export type MarkdownTabProps = {
  client: Pick<
    Client,
    "readFile" | "writeFile" | "readProperties" | "writeProperties"
  >
  file: OpenedPluginFile
  revision?: number
  saveRef?: RefObject<(() => Promise<void>) | undefined>
  onSaved?: (path: string, text: string) => void
  /** The link picker's keys (Ctrl+K), when the app has a picker. */
  linkPicker?: LinkPickerController
  /** Reports the editor's view as it takes focus, and `null` as it goes. */
  onView?: (view: EditorView | null, path: string) => void
}

/**
 * A Markdown note (ADR-0031): its text in the code editor, with its
 * frontmatter shown as the properties panel above it. The live preview comes
 * with a later ticket.
 */
export function MarkdownTab({
  client,
  file,
  revision,
  saveRef,
  onSaved,
  linkPicker,
  onView,
}: MarkdownTabProps) {
  const view = useRef<EditorView | null>(null)
  const [read, setRead] = useState<NoteProperties>()
  const [writeError, setWriteError] = useState<string>()
  const latestRead = useRef(0)
  const latestWrite = useRef(0)

  const refresh = useCallback(
    (text: string) => {
      const request = ++latestRead.current
      client.readProperties(text, true).then(
        (result) => {
          if (request === latestRead.current) setRead(result)
        },
        (cause: unknown) => {
          if (request === latestRead.current) setWriteError(String(cause))
        },
      )
    },
    [client],
  )

  const write = useCallback(
    (properties: Property[]) => {
      const editor = view.current
      if (!editor) return
      const before = editor.state.doc.toString()
      const request = ++latestWrite.current
      // Show the edit at once; the next click builds on it.
      latestRead.current++
      setRead((current) => {
        if (!current) return current
        const title = properties.find((property) => property.key === "title")
        return {
          ...current,
          properties,
          title: typeof title?.value === "string" ? title.value : null,
        }
      })
      client.writeProperties(before, properties, true).then(
        (after) => {
          if (request !== latestWrite.current) return
          setWriteError(undefined)
          if (view.current !== editor) return
          const current = editor.state.doc.toString()
          // An edit typed meanwhile wins; the panel follows it.
          if (current !== before) return refresh(current)
          editor.dispatch({
            changes: smallestChange(before, after),
            userEvent: "input.properties",
          })
        },
        (cause: unknown) => {
          if (request !== latestWrite.current) return
          setWriteError(cause instanceof Error ? cause.message : String(cause))
          refresh(before)
        },
      )
    },
    [client, refresh],
  )

  const onViewRef = useRef(onView)
  useEffect(() => {
    onViewRef.current = onView
  }, [onView])
  useEffect(() => {
    const path = file.path
    return () => onViewRef.current?.(null, path)
  }, [file.path])

  const extensions = useMemo(
    () => [
      ...(linkPicker?.extensions ?? []),
      EditorView.domEventHandlers({
        focus: (_event, editor) => {
          onView?.(editor, file.path)
        },
      }),
    ],
    [linkPicker, file.path, onView],
  )

  const onText = useCallback(
    (text: string) => {
      refresh(text)
      if (view.current) onViewRef.current?.(view.current, file.path)
    },
    [refresh, file.path],
  )

  return (
    <div className="flex size-full min-h-0 flex-col">
      {read && (read.properties.length > 0 || read.error || writeError) && (
        <div className="px-3 pt-2">
          <PropertiesPanel
            read={read}
            readOnly={false}
            writeError={writeError}
            onChange={write}
          />
        </div>
      )}
      <div className="min-h-0 flex-1">
        <CodeTab
          file={file}
          revision={revision}
          read={(path) => readVaultText(client, path)}
          write={(path, text) => client.writeFile(path, text)}
          saveRef={saveRef}
          onSaved={onSaved}
          viewRef={view}
          onText={onText}
          extensions={extensions}
        />
      </div>
    </div>
  )
}
