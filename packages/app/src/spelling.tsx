import type { WorkspaceSettings } from "@rocky/client"
import type { LanguageState, Spelling } from "@rocky/spelling"
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useId,
  useSyncExternalStore,
} from "react"

import { Section } from "./settings-section.tsx"
import { TabNotice } from "./tab-state.tsx"

/** What checks the spelling of the notes below it; none where it can't be. */
export const SpellingContext = createContext<Spelling | undefined>(undefined)

/** The vault's setting: the tags of the languages it is written in. */
const SETTING = "spelling.languages"

function languagesOf(settings: WorkspaceSettings | undefined): string[] {
  const saved = settings?.[SETTING]
  return Array.isArray(saved)
    ? saved.filter((id): id is string => typeof id === "string")
    : []
}

/** Checks spelling in the open vault's languages. */
export function useSpellingLanguages(
  spelling: Spelling | undefined,
  settings: WorkspaceSettings | undefined,
) {
  useEffect(() => spelling?.choose(languagesOf(settings)), [spelling, settings])
}

const NONE: readonly LanguageState[] = []
const unchanging = () => () => {}

function useChosen(spelling: Spelling | undefined) {
  return useSyncExternalStore(
    spelling?.subscribe ?? unchanging,
    spelling?.chosen ?? (() => NONE),
  )
}

const nameOf = (spelling: Spelling, id: string) =>
  spelling.languages.find((language) => language.id === id)?.name ?? id

/** Says that spelling is not checked, while a dictionary cannot be had. */
export function SpellingNotice() {
  const spelling = use(SpellingContext)
  const failed = useChosen(spelling).filter(({ state }) => state === "failed")
  const [first] = failed
  if (!spelling || !first) return null
  const names = failed.map(({ id }) => nameOf(spelling, id)).join(", ")
  return (
    <TabNotice onRetry={() => spelling.retry()}>
      Spelling is not checked, as there is no dictionary for {names}:{" "}
      {first.problem}.
    </TabNotice>
  )
}

/** The languages that the vault's notes are checked in. */
export function SpellingSetting({
  settings,
  onChange,
}: {
  settings: WorkspaceSettings
  onChange: (settings: WorkspaceSettings) => void
}) {
  const spelling = use(SpellingContext)
  const chosen = useChosen(spelling)
  const id = useId()
  if (!spelling) return null
  const languages = languagesOf(settings)
  const known = new Set(spelling.languages.map((language) => language.id))
  // One that another version of Rocky has can still be turned off.
  const others = languages.filter((language) => !known.has(language))
  const row = (language: string, name: string, about?: ReactNode) => {
    const progress = chosen.find((one) => one.id === language)
    return (
      <div key={language}>
        <label className="flex min-h-6 w-fit cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            className="accent-primary"
            aria-describedby={`${id}-${language}`}
            checked={languages.includes(language)}
            onChange={(event) =>
              onChange({
                ...settings,
                [SETTING]: event.target.checked
                  ? [...languages, language]
                  : languages.filter((one) => one !== language),
              })
            }
          />
          {name}
        </label>
        <p
          id={`${id}-${language}`}
          className="text-muted-foreground pl-5 text-xs"
        >
          {about}
          {progress?.state === "loading" && <> Getting the dictionary…</>}
          {progress?.state === "failed" && (
            <span className="text-destructive">
              {" "}
              No dictionary: {progress.problem}.
            </span>
          )}
        </p>
      </div>
    )
  }
  return (
    <Section
      title="Spelling"
      help="Underlines words in notes that none of these languages has. Each device downloads the dictionaries it needs, once."
    >
      {spelling.languages.map(({ id: language, name, ...dictionary }) =>
        row(
          language,
          name,
          <>
            {dictionary.megabytes} MB, licence:{" "}
            <a
              href={dictionary.source}
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              {dictionary.licence}
            </a>
            .
          </>,
        ),
      )}
      {others.map((language) => row(language, language))}
    </Section>
  )
}
