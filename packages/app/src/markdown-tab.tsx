import { Compartment } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { Client, NoteProperties, Property } from "@rocky/client"
import type { LinkPickerController } from "@rocky/editor"
import { Button } from "@rocky/ui/components/button"
import { obsidianMd, reparse } from "codemirror-obsidian-md/editor"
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
import {
  type MarkdownPreviewHost,
  markdownPreview,
  parseMarkdownPreview,
} from "./markdown-preview.ts"
import { PropertiesPanel } from "./properties-panel.tsx"
import { smallestChange } from "./text-change.ts"
import { readVaultText } from "./vault-text.ts"

export type MarkdownTabProps = {
  client: Pick<
    Client,
    | "readFile"
    | "writeFile"
    | "readProperties"
    | "writeProperties"
    | "resolveLink"
    | "watchVault"
  >
  file: OpenedPluginFile
  revision?: number
  onFollowLink: MarkdownPreviewHost["follow"]
  onOpenWebLink?: MarkdownPreviewHost["openWeb"]
  saveRef?: RefObject<(() => Promise<void>) | undefined>
  onSaved?: (path: string, text: string) => void
  /** The link picker's keys (Ctrl+K), when the app has a picker. */
  linkPicker?: LinkPickerController
  doubleBracket?: boolean
  /** Reports the editor's view as it takes focus, and `null` as it goes. */
  onView?: (view: EditorView | null, path: string) => void
}

/**
 * A Markdown note (ADR-0031): source and live preview share the same editor
 * document, with frontmatter also shown in the properties panel.
 */
export function MarkdownTab({
  client,
  file,
  revision,
  onFollowLink,
  onOpenWebLink,
  saveRef,
  onSaved,
  linkPicker,
  doubleBracket,
  onView,
}: MarkdownTabProps) {
  const view = useRef<EditorView | null>(null)
  useEffect(() => {
    linkPicker?.setDoubleBracket(view.current, doubleBracket ?? false)
  }, [linkPicker, doubleBracket])
  const preview = useRef(new Compartment())
  const [source, setSource] = useState(false)
  const sourceRef = useRef(false)
  const actions = useRef({ onFollowLink, onOpenWebLink })
  useEffect(() => {
    actions.current = { onFollowLink, onOpenWebLink }
  }, [onFollowLink, onOpenWebLink])
  const buildPreview = useCallback(
    () =>
      markdownPreview(
        {
          client,
          follow: (...args) => actions.current.onFollowLink(...args),
          openWeb: (...args) =>
            actions.current.onOpenWebLink?.(...args) ?? false,
        },
        [file.path],
      ),
    [client, file.path],
  )

  function toggleSource() {
    const next = !sourceRef.current
    sourceRef.current = next
    setSource(next)
    const editor = view.current
    if (!editor) return
    editor.dispatch({
      effects: preview.current.reconfigure(next ? [] : buildPreview()),
    })
    reparse(editor)
  }

  useEffect(
    () =>
      client.watchVault?.((delta) => {
        const editor = view.current
        if (!editor || sourceRef.current) return
        const otherFileChanged = delta.changed.some(
          (path) => path !== file.path,
        )
        if (otherFileChanged || delta.added.length || delta.removed.length) {
          editor.dispatch({
            effects: preview.current.reconfigure(buildPreview()),
          })
          reparse(editor)
        }
      }),
    [client, file.path, buildPreview],
  )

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
          linkPicker?.setDoubleBracket(editor, doubleBracket ?? false)
          onView?.(editor, file.path)
        },
      }),
    ],
    [linkPicker, doubleBracket, file.path, onView],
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
      <div className="flex justify-end px-3 pt-1">
        <Button
          variant="outline"
          size="sm"
          aria-pressed={source}
          onClick={toggleSource}
        >
          Source
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <CodeTab
          file={file}
          revision={revision}
          read={(path) => readVaultText(client, path, { preserveBom: true })}
          write={(path, text) => client.writeFile(path, text)}
          saveRef={saveRef}
          onSaved={onSaved}
          viewRef={view}
          onText={onText}
          extensions={extensions}
          documentExtensions={(text) => [
            obsidianMd(text, { parser: parseMarkdownPreview }),
            preview.current.of(sourceRef.current ? [] : buildPreview()),
          ]}
        />
      </div>
    </div>
  )
}
