import type { Client, VaultRef } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react"

import { Section } from "./settings-section.tsx"
import { SpellingContext } from "./spelling.tsx"
import { messageOf } from "./tab-state.tsx"

/** Where the vault keeps the words the user added to its spelling. */
const DICTIONARY = ".rocky/dictionary.txt"
const NONE: readonly string[] = []

/** The words the user added to the open vault's spelling. */
export type OwnWords = {
  words: readonly string[]
  /** Why they could not be read, if so. */
  problem?: string
  add(word: string): Promise<void>
  remove(word: string): Promise<void>
}

/** None where spelling can't be checked, or without a vault. */
export const OwnWordsContext = createContext<OwnWords | undefined>(undefined)

/** Keeps what checks the spelling up to date with the open vault's words. */
export function OwnWordsProvider({
  client,
  vault,
  children,
}: {
  client: Client | undefined
  vault: VaultRef | undefined
  children: ReactNode
}) {
  const spelling = use(SpellingContext)
  const [known, setKnown] = useState<{
    vault: VaultRef
    words: readonly string[]
    problem?: string
  }>()
  const open = useRef<VaultRef>(undefined)
  /** Counts the reads: only the last one's answer is taken. */
  const reads = useRef(0)

  const read = useCallback(async () => {
    if (!client || !vault || open.current !== vault) return
    const turn = ++reads.current
    const isLast = () => turn === reads.current && open.current === vault
    try {
      const words = await client.readDictionary()
      if (isLast()) setKnown({ vault, words })
    } catch (cause) {
      if (!isLast()) return
      setKnown((before) => ({
        vault,
        words: before?.vault === vault ? before.words : NONE,
        problem: messageOf(cause),
      }))
    }
  }, [client, vault])

  const isChecked = spelling !== undefined
  useEffect(() => {
    if (!isChecked || !client || !vault) return
    open.current = vault
    // From before the first read, so that no change after that is missed.
    const stop = client.watchVault?.(({ changed }) => {
      if (changed.includes(DICTIONARY) || changed.includes("")) void read()
    })
    void read()
    return () => {
      open.current = undefined
      stop?.()
    }
  }, [isChecked, client, vault, read])

  const current = known?.vault === vault ? known : undefined
  const words = current?.words ?? NONE
  useEffect(() => spelling?.setWords(words), [spelling, words])

  const problem = current?.problem
  const value = useMemo((): OwnWords | undefined => {
    if (!isChecked || !client || !vault) return undefined
    const change = async (write: Promise<void>) => {
      await write
      await read()
    }
    return {
      words,
      problem,
      // As the notes' words are compared.
      add: (word) =>
        change(client.addWord(word.normalize().replaceAll("’", "'"))),
      remove: (word) => change(client.removeWord(word)),
    }
  }, [isChecked, client, vault, read, words, problem])
  return <OwnWordsContext value={value}>{children}</OwnWordsContext>
}

/** Lists the user's own words in the workspace settings, to add and remove. */
export function OwnWordsSetting() {
  const own = use(OwnWordsContext)
  const id = useId()
  const [typed, setTyped] = useState("")
  const [error, setError] = useState<string>()
  const field = useRef<HTMLInputElement>(null)
  if (!own) return null
  const { words, problem } = own
  const sorted = [...new Set(words)].toSorted((one, other) =>
    one.localeCompare(other),
  )

  async function add() {
    const word = typed.trim()
    if (!own || !word) return
    if (/\s/.test(word)) {
      setError("Add one word at a time.")
      return
    }
    try {
      await own.add(word)
      setError(undefined)
      // Unless the next one is being typed already.
      setTyped((now) => (now.trim() === word ? "" : now))
    } catch (cause) {
      setError(`“${word}” could not be added: ${messageOf(cause)}`)
    }
  }

  async function remove(word: string) {
    try {
      await own?.remove(word)
      setError(undefined)
      // The button that had the focus is gone.
      field.current?.focus()
    } catch (cause) {
      setError(`“${word}” could not be removed: ${messageOf(cause)}`)
    }
  }

  const shown = error ?? (problem && `Your words could not be read: ${problem}`)
  return (
    <Section
      title="Your words"
      help="Words you added are right in every language. They are kept in this vault's .rocky/dictionary.txt."
    >
      <form
        className="flex max-w-xs gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <Input
          ref={field}
          aria-label="Word to add"
          aria-describedby={shown && `${id}-error`}
          placeholder="Add a word"
          autoCapitalize="none"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button type="submit" variant="outline" disabled={!typed.trim()}>
          Add
        </Button>
      </form>
      {shown && (
        <p id={`${id}-error`} role="alert" className="text-destructive text-xs">
          {shown}
        </p>
      )}
      {sorted.length > 0 && (
        <ul
          aria-label="Your words"
          className="mt-1 max-h-60 max-w-xs divide-y overflow-y-auto"
        >
          {sorted.map((word) => (
            <li key={word} className="flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1 break-words">{word}</span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove ${word}`}
                onClick={() => void remove(word)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
