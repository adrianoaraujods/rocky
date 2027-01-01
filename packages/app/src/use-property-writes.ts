import type { EditorView } from "@codemirror/view"
import type { Client, NoteProperties, Property } from "@rocky/client"
import { useCallback, useRef, useState } from "react"

import { type PropertyMove, withMoves } from "./property-moves.ts"
import { messageOf } from "./tab-state.tsx"
import { smallestChange } from "./text-change.ts"
import {
  UnwrittenProperties,
  withProperties,
  type WrittenProperties,
} from "./unwritten-properties.ts"

type PropertyWrites = {
  /** The properties in the editor's text, with the edits on their way there. */
  read: NoteProperties | undefined
  /** Why the last edit could not be written, if it could not. */
  writeError: string | undefined
  /** Takes the properties `read` from the editor's `text`. */
  show: (text: string, read: NoteProperties) => void
  /** Says why the properties could not be read or written. */
  fail: (cause: unknown) => void
  /**
   * Writes `properties`, after an edit to `key`, into the editor's header;
   * done once that is in the text, and fails when it is refused.
   */
  write: (properties: Property[], key: string) => Promise<void>
  /**
   * Moves a property in the editor's header. A move that is refused is given
   * up and told of in `writeError`: only other edits fail this.
   */
  move: (move: PropertyMove) => Promise<void>
  /** Gives up the edits that were refused. */
  dropRefused: () => void
}

/**
 * What a note's panel shows of its properties, and the writer of the panel's
 * edits into the text of the editor in `view`, each a step of its own to undo.
 */
export function usePropertyWrites(
  client: Pick<Client, "readProperties" | "writeProperties"> | undefined,
  view: { readonly current: EditorView | null },
  /** Takes each write under way. */
  track: (write: Promise<unknown>) => void,
  documentType?: string,
): PropertyWrites {
  const [read, setRead] = useState<NoteProperties>()
  const [writeError, setWriteError] = useState<string>()
  const [unwritten] = useState(() => new UnwrittenProperties(documentType))
  // The text a move was refused in: another may let it be made.
  const refusedIn = useRef<string>(undefined)

  const show = useCallback(
    (text: string, now: NoteProperties) => {
      setRead(unwritten.shown(text, now))
      if (refusedIn.current === undefined || refusedIn.current === text) return
      refusedIn.current = undefined
      setWriteError(undefined)
    },
    [unwritten],
  )

  const fail = useCallback((cause: unknown) => {
    refusedIn.current = undefined
    setWriteError(messageOf(cause))
  }, [])

  const put = useCallback(
    (
      start: (
        client: Pick<Client, "readProperties" | "writeProperties">,
        now: () => string | undefined,
      ) => Promise<WrittenProperties | undefined>,
    ) => {
      const editor = view.current
      if (!client || !editor) return Promise.resolve()
      const now = () =>
        view.current === editor ? editor.state.doc.toString() : undefined
      const done = start(client, now).then(
        (written) => {
          if (!written) return
          const { before, after } = written
          if ("refused" in written) {
            fail(written.refused)
            refusedIn.current = after
            setRead((current) => unwritten.again() ?? current)
          } else {
            refusedIn.current = undefined
            setWriteError(undefined)
          }
          if (before === after) return
          editor.dispatch({
            changes: smallestChange(before, after),
            userEvent: "input.properties",
          })
        },
        (cause: unknown) => {
          fail(cause)
          // A move made with the edit is given up.
          setRead((current) => unwritten.again() ?? current)
          throw cause
        },
      )
      track(done)
      return done
    },
    [client, view, track, unwritten, fail],
  )

  // Both show the edit at once: the next one must build on it even over a
  // slower transport.
  const write = useCallback(
    (properties: Property[], key: string) => {
      setRead((current) => current && withProperties(current, properties))
      const value = properties.find((property) => property.key === key)?.value
      return put((to, now) => unwritten.write(to, now, key, value))
    },
    [put, unwritten],
  )
  const move = useCallback(
    (to: PropertyMove) => {
      setRead(
        (current) =>
          current &&
          withProperties(current, withMoves(current.properties, [to])),
      )
      return put((host, now) => unwritten.move(host, now, to))
    },
    [put, unwritten],
  )

  const dropRefused = useCallback(() => {
    unwritten.dropRefused()
    refusedIn.current = undefined
    setWriteError(undefined)
  }, [unwritten])

  return { read, writeError, show, fail, write, move, dropRefused }
}
